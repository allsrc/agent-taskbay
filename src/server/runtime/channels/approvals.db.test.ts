import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { asking, onEachDatabase, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { AccessGrantEntity } from "../../adapters/db/entities";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import type { PersonActor } from "../../application/ports/actor";
import { NOTIFICATION_TOPIC } from "../../application/ports/notifications";
import type { ChannelPorts, NewDelivery, Settlement } from "../../application/ports/channels";
import { unansweredId } from "../../application/services/event-identity";
import { MAX_OUTSIDE, type ChannelRecord, type ChannelsAllowed } from "../../domain/channel-model";
import { createNotificationFanout } from "../notification-delivery";
import { readApprovalAudience, readTold } from "./approvals";
import { channelUnitOfWork } from "./ports";

const HOUR = 3_600_000;
const NONE: ChannelsAllowed = { webhook: false, slack: false, teams: false, emailHosts: [], testOrigin: null }, ALLOWED: ChannelsAllowed = { ...NONE, slack: true, emailHosts: ["smtp.example.com"] };

onEachDatabase("who is told about an approval", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, store: ReturnType<typeof channelStore>, slack: ChannelRecord, email: ChannelRecord, started: PersonActor[];
  beforeAll(async () => { ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); started = [w.admin, w.alice, w.bob, w.carol]; }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "");
    for (const table of ["channel_deliveries", "channel_accounts", "channels"]) await store.sql(`delete from ${table}`);
    await store.sql(`update memberships set enabled = (id in (${started.map(() => "?").join(", ")})), quiet_hours_json = null`, started.map((who) => who.membershipId));
    await store.sql("update agents set approval_team_id = null, share_action = 'never'");
    await store.sql("update outbox_messages set status = 'processed' where status = 'pending'");
    slack = await store.channel("slack"); email = await store.channel("email");
  });

  const work = <T>(run: (ports: ChannelPorts) => Promise<T>) => channelUnitOfWork({ orm: w.orm }).run(run);
  const audience = (who = w.admin, allowed = ALLOWED, agentId = w.agentId) => readApprovalAudience(who, agentId, { orm: w.orm, allowed });
  const told = (who: PersonActor, id: string, allowed = ALLOWED) => readTold(who, id, { orm: w.orm, allowed });
  const setApprovals = (change: { approvalTeamId?: string | null }) => w.orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, change, new Date()));
  const team = async (name: string, ...members: PersonActor[]) => {
    const id = randomUUID(); await store.sql("insert into teams (id, organization_id, name, enabled) values (?, ?, ?, true)", [id, w.org, name]);
    for (const member of members) await store.sql("insert into team_memberships (id, team_id, membership_id) values (?, ?, ?)", [randomUUID(), id, member.membershipId]);
    await setApprovals({ approvalTeamId: id });
    return id;
  };
  /** The agent asks for an approval in a task that nobody here started. */
  const asked = async () => { const id = `told-${randomUUID()}`; await w.observe(asking(id), { origin: "discovered" }); return (await w.latest(id))!; };
  /** Who got this approval in Taskbay, by name. */
  const inbox = async (requestId: string) => (await store.sql<{ name: string }>(`select u.display_name as name from notification_recipients r join notifications n on n.id = r.notification_id join memberships m on m.id = r.membership_id join users u on u.id = m.user_id
    where n.subject_id = ? and n.kind = 'approval.requested' order by u.display_name`, [requestId])).map(({ name }) => name);
  const fan = async () => { const fanout = createNotificationFanout({ orm: w.orm }); while (await fanout.runOne()) { /* All of them. */ } };
  const names = (view: { people: Array<{ name: string }> } | null | undefined) => view!.people.map(({ name }) => name);

  it("names exactly the people who are told about the next approval", async () => {
    const dora = await w.operator(`dora-${randomUUID()}`), reader = await w.person(`reader-${randomUUID()}`); await w.grant(reader, null, "read");
    const viewer = await w.person(`viewer-${randomUUID()}`, "viewer"); await w.grant(viewer);
    const agree = async (expected: string[]) => { const view = await audience(), request = await asked(); await fan(); expect([names(view), view!.total]).toEqual([expected, expected.length]); expect(await inbox(request.id)).toEqual(expected); };
    await agree(["admin", "alice", "bob", "carol", dora.displayName]);
    await w.enabled(dora, false); await w.orm.em.fork().nativeUpdate(AccessGrantEntity, { subjectId: w.carol.membershipId }, { enabled: false });
    await agree(["admin", "alice", "bob"]);
    await w.orm.em.fork().nativeUpdate(AccessGrantEntity, { subjectId: w.carol.membershipId }, { enabled: true });
  });

  it("names the team first, and everyone if the team cannot review or is disabled", async () => {
    const outsider = await w.person(`outsider-${randomUUID()}`);
    const finance = await team("Finance", w.bob, outsider);
    expect(await audience()).toMatchObject({ why: "team", people: [{ name: "bob" }], total: 1, others: 3, choice: { team: { id: finance, name: "Finance", enabled: true } } });
    await store.sql("update teams set enabled = false where id = ?", [finance]);
    expect(await audience()).toMatchObject({ why: "everyone", total: 4, others: 0, choice: { team: { name: "Finance", enabled: false } } });
    expect((await audience())!.choice!.teams.map(({ id }) => id), "nobody can choose it").not.toContain(finance);
    await team("Strangers", outsider);
    expect(await audience()).toMatchObject({ why: "everyone", total: 4, choice: { team: { name: "Strangers", enabled: true } } });
  });

  it("counts as reached only who has a link that works and wants such messages", async () => {
    await store.linked(slack.id, w.alice.membershipId, "U-ALICE"); await store.linked(slack.id, w.bob.membershipId, "U-BOB", { notify: "off" }); await store.linked(email.id, w.alice.membershipId, "alice@example.com"); await store.linked(email.id, w.admin.membershipId, "admin@example.com");
    await store.linked(email.id, w.carol.membershipId, "carol@example.com"); await store.sql("update channel_accounts set problem = 'address_refused' where external_id = 'carol@example.com'");
    const reached = async (allowed = ALLOWED) => { const view = await audience(w.admin, allowed); return [view!.outside, ...view!.people.filter(({ channels }) => channels.length).map(({ name, channels }) => `${name}: ${channels.join(", ")}`)]; };
    expect(await reached()).toEqual([2, "admin: email", "alice: slack, email"]);
    expect(await reached({ ...ALLOWED, emailHosts: [] }), "what the operator does not allow any more reaches nobody").toEqual([1, "alice: slack"]);
    await store.sql("update channels set state = 'off'");
    expect(await reached()).toEqual([0]);
  });

  it("reaches nobody outside when that were too many, except the team, and says how many come later", async () => {
    const many = await Promise.all(Array.from({ length: MAX_OUTSIDE }, (_, index) => w.operator(`many-${index}-${randomUUID()}`)));
    for (const who of [w.bob, many[0]!]) await store.linked(slack.id, who.membershipId, `U-${who.membershipId}`);
    const all = MAX_OUTSIDE + 4;
    expect(await audience()).toMatchObject({ why: "everyone", total: all, outside: 0, others: 0 });
    expect((await audience())!.people).toHaveLength(MAX_OUTSIDE);
    await team("Few", w.bob, w.carol);
    expect(await audience()).toMatchObject({ why: "team", total: 2, outside: 1, others: all - 2, people: [{ name: "bob", channels: ["slack"] }, { name: "carol", channels: [] }] });
    await team("Most", ...many, w.bob);
    expect(await audience()).toMatchObject({ why: "team", total: MAX_OUTSIDE + 1, outside: 0 });
  }, 120_000);

  it("is for people who may operate the agent, and names the teams only to administrators", async () => {
    await team("Finance", w.bob);
    expect(Object.keys((await audience(w.alice))!)).not.toContain("choice");
    expect(JSON.stringify(await audience(w.alice))).not.toContain("Finance");
    const one = await w.person(`one-skill-${randomUUID()}`), reader = await w.person(`reads-${randomUUID()}`), nobody = await w.person(`nobody-${randomUUID()}`);
    expect((await audience())!.skillOnly).toBe(false);
    await w.grant(one, "public"); await w.grant(reader, null, "read");
    expect((await audience())!.skillOnly, "they hear of some approvals, and are not in this list").toBe(true);
    for (const who of [one, reader]) await expect(audience(who)).rejects.toMatchObject({ status: 403 });
    expect([await audience(nobody), await audience(w.admin, ALLOWED, randomUUID()), await audience(w.admin, ALLOWED, "nope")]).toEqual([undefined, undefined, undefined]);
  });

  it("has nothing to say where no channel reaches people, unless a team is set that somebody may want to remove", async () => {
    expect([await audience(w.admin, NONE), await audience(w.admin, { ...NONE, webhook: true })]).toEqual([null, null]);
    await team("Finance", w.bob);
    expect(await audience(w.admin, NONE)).toMatchObject({ kinds: [], why: "team", outside: 0, choice: { team: { name: "Finance" } } });
  });

  it("says who was written to, when, and why not, and nothing else about them", async () => {
    const request = await asked(), now = new Date();
    const names = ["ada", "ben", "cem", "dee"], people = await Promise.all(names.map((name) => w.operator(`${name}-${randomUUID()}`)));
    const links = await Promise.all(people.map((who, index) => store.linked(slack.id, who.membershipId, `U-${names[index]}`)));
    const plan = (...rows: NewDelivery[]) => work(({ channels }) => channels.plan(rows, now)), card = (index: number, over: Partial<NewDelivery> = {}) => store.card({ channelId: slack.id, accountId: links[index]! }, request.id, { availableAt: now, ...over });
    const settle = (row: Settlement["row"]) => work(async ({ channels }) => { const [taken] = await channels.claim("slack", "w", now, new Date(now.getTime() + 60_000), { pace: { postMs: 0, updateMs: 0 }, notices: 1 }); return channels.settle("w", taken!, { row }, now); });
    await plan(card(0)); await settle({ status: "sent", message: { conversation: "D-U-ada", message: "1.1" } });
    await plan(card(1)); await settle({ status: "failed", errorCode: "person_gone" });
    await plan(card(2)); await settle({ status: "skipped" });
    const seven = new Date(now.getTime() + 9 * HOUR); await plan(card(3, { availableAt: seven, waits: "quiet_hours" }));
    const view = (await told(w.bob, request.id))!, of = (index: number) => view.sent.find(({ name }) => name === people[index]!.displayName);
    expect([0, 1, 2, 3].map(of)).toEqual([
      { name: people[0]!.displayName, channel: "slack", version: 1, state: "sent", sentAt: now.toISOString(), dueAt: null, errorCode: null },
      { name: people[1]!.displayName, channel: "slack", version: 1, state: "not_sent", sentAt: null, dueAt: null, errorCode: "person_gone" },
      { name: people[2]!.displayName, channel: "slack", version: 1, state: "not_needed", sentAt: null, dueAt: null, errorCode: null },
      { name: people[3]!.displayName, channel: "slack", version: 1, state: "waiting", sentAt: null, dueAt: seven.toISOString(), errorCode: "quiet_hours" }]);
    const secrets = (await store.sql<{ click_key: string; id: string; account_id: string }>("select click_key, id, account_id from channel_deliveries")).flatMap(Object.values) as string[];
    for (const secret of [...secrets, ...names.map((name) => `U-${name}`), "1.1"]) expect(JSON.stringify(view)).not.toContain(secret);

    // A card that is out and waits for a change was sent all the same.
    await work(({ channels }) => channels.refreshRequest(w.org, request.id, new Date()));
    expect((await told(w.bob, request.id))!.sent.find(({ name }) => name === people[0]!.displayName)).toMatchObject({ state: "sent", sentAt: now.toISOString(), dueAt: expect.any(String) });
  }, 120_000);

  it("shows a line by mail without a version", async () => {
    await store.linked(email.id, w.bob.membershipId, "bob@example.com");
    const request = await asked(); await fan();
    const [notification] = await store.sql<{ id: string }>("select id from notifications where subject_id = ? and kind = 'approval.requested'", [request.id]);
    await work(async ({ channels }) => { const [link] = await channels.destinations(w.org, [w.bob.membershipId]); await channels.plan([{ ...store.card(link!, request.id), kind: "notice", requestId: null, revision: null, notificationId: notification!.id }], new Date()); });
    expect((await told(w.alice, request.id))!.sent).toMatchObject([{ name: "bob", channel: "email", version: null, state: "waiting" }]);
  });

  it("says when everyone else is told, only while that will happen", async () => {
    const at = new Date(Date.now() + HOUR), later = async (requestId: string, revision: number) => work(({ outbox }) => outbox.enqueueOnce({ id: unansweredId(requestId, revision), organizationId: w.org, topic: NOTIFICATION_TOPIC, aggregateType: "notification", aggregateId: requestId,
      payloadJson: {}, availableAt: at, attempts: 0, status: "pending", leaseOwner: null, leaseUntil: null, lastError: null, createdAt: new Date(), processedAt: null }));
    const [first, second] = [await asked(), await asked()];
    expect(await told(w.bob, first.id)).toEqual({ sent: [], everyoneElseAt: null });
    for (const { id } of [first, second]) await later(id, 1);
    expect(await told(w.bob, first.id)).toEqual({ sent: [], everyoneElseAt: at.toISOString() });
    await w.decide(w.bob, first, "delegate", { delegateMembershipId: w.carol.membershipId });
    await w.decide(w.bob, second, "reject");
    for (const { id } of [first, second]) expect((await told(w.bob, id))!.everyoneElseAt).toBeNull();
    const ranOut = await asked(); await later(ranOut.id, 1); await w.runOut(ranOut.id);
    expect((await told(w.bob, ranOut.id))!.everyoneElseAt, "no worker has closed it yet").toBeNull();
  });

  it("is for people who may operate the agent, and has nothing to say without channels", async () => {
    const request = await asked(), reader = await w.person(`looks-${randomUUID()}`), nobody = await w.person(`none-${randomUUID()}`); await w.grant(reader, null, "read");
    await expect(told(reader, request.id)).rejects.toMatchObject({ status: 403 });
    expect([await told(nobody, request.id), await told(w.admin, randomUUID()), await told(w.admin, "nope")]).toEqual([undefined, undefined, undefined]);
    expect(await told(w.bob, request.id, NONE)).toBeNull();
    const account = await store.linked(slack.id, w.bob.membershipId, "U-BOB"); await work(({ channels }) => channels.plan([store.card({ channelId: slack.id, accountId: account }, request.id)], new Date()));
    expect((await told(w.bob, request.id, NONE))!.sent, "what was sent stays on record").toHaveLength(1);
  });
});
