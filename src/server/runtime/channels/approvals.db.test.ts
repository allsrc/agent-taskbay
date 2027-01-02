import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { asking, onEachDatabase, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import type { PersonActor } from "../../application/ports/actor";
import { MAX_OUTSIDE, type ChannelRecord, type ChannelsAllowed } from "../../domain/channel-model";
import { readApprovalAudience, readTold } from "./approvals";
import { ALLOWED, channelEnvironment, channelWorld, HOUR, MINUTE, type ChannelWorld } from "./channels.test.support";

const NONE: ChannelsAllowed = { webhook: false, slack: false, teams: false, emailHosts: [], testOrigin: null };

/** What people read about who hears of an approval, and who then really hears of it: from the fan-out and the delivery to the fake platforms. */
onEachDatabase("who is told about an approval", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord, email: ChannelRecord, started: PersonActor[];
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); started = [w.admin, w.alice, w.bob, w.carol]; }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    channelEnvironment(); await w.tidy(); c = await channelWorld(w); slack = await c.open("slack"); email = await c.open("email");
    // The people of other tests are gone.
    await c.store.sql(`update memberships set enabled = (id in (${started.map(() => "?").join(", ")}))`, started.map((who) => who.membershipId));
  });

  const audience = (who = w.admin, allowed = ALLOWED, agentId = w.agentId) => readApprovalAudience(who, agentId, { orm: w.orm, allowed });
  const told = (who: PersonActor, id: string, allowed = ALLOWED) => readTold(who, id, { orm: w.orm, allowed });
  const names = (rows: Array<{ who: string } | { name: string }>) => [...new Set(rows.map((row) => "who" in row ? row.who : row.name))].sort();
  /** The agent asks for an approval in a task that nobody here started, so that nobody is left out. */
  const asked = async () => { const id = `told-${randomUUID()}`; await w.observe(asking(id, undefined, { risk: "low" }), { origin: "discovered" }); return (await w.latest(id))!; };

  /** Reads the page of the agent, lets the agent ask, and compares everything the page said with what then happened. */
  const agree = async () => {
    const view = (await audience())!, before = { slack: (await c.rows()).length, email: (await c.rows("email")).length };
    const request = await asked(); await c.fan();
    const inbox = names(await c.inbox("approval.requested", request.id)), cards = names((await c.rows()).slice(before.slack)), mails = names((await c.rows("email")).slice(before.email));
    expect(view.total).toBe(inbox.length);
    if (view.total <= MAX_OUTSIDE) expect(names(view.people)).toEqual(inbox);
    const reached = (kind: "slack" | "email") => names(view.people.filter(({ channels }) => channels.includes(kind)));
    expect([reached("slack"), reached("email"), view.outside]).toEqual([cards, mails, new Set([...cards, ...mails]).size]);
    const page = (await told(w.bob, request.id))!;
    expect([names(page.sent), page.everyoneElseAt !== null]).toEqual([[...new Set([...cards, ...mails])].sort(), view.others > 0]);
    c.pass(HOUR + MINUTE); await c.fan();
    expect((await c.inbox("approval.unanswered", request.id)).length).toBe(view.others);
    return view;
  };

  it("names exactly the people who are told about the next approval, and where", async () => {
    for (const who of [w.admin, w.alice, w.carol]) await c.link(slack, who);
    await c.link(slack, w.bob, { notify: "off" }); await c.link(email, w.bob); await c.link(email, w.carol, { problem: "address_refused" });
    expect(await agree()).toMatchObject({ why: "everyone", total: 4, others: 0 });
    const team = await c.team(w.bob, w.carol);
    expect(await agree()).toMatchObject({ why: "team", total: 2, others: 2 });
    await c.store.sql("update teams set enabled = false where id = ?", [team]);
    expect(await agree()).toMatchObject({ why: "everyone", total: 4, choice: { team: { id: team, enabled: false } } });
    expect((await audience())!.choice!.teams.map(({ id }) => id), "nobody can choose it").not.toContain(team);
    await c.team(await w.person(`stranger-${randomUUID()}`));
    expect(await agree()).toMatchObject({ why: "everyone", total: 4, choice: { team: { enabled: true } } });
    await w.enabled(w.carol, false);
    const reader = await w.person(`reader-${randomUUID()}`), viewer = await w.person(`viewer-${randomUUID()}`, "viewer"); await w.grant(reader, null, "read"); await w.grant(viewer);
    expect(names((await agree()).people)).toEqual(["admin", "alice", "bob"]);
  }, 120_000);

  it("reaches nobody outside when that were too many, except the team, and says how many come later", async () => {
    await c.link(slack, w.bob);
    for (let index = 0; index < MAX_OUTSIDE; index++) await w.operator(`many-${index}-${randomUUID()}`);
    const all = MAX_OUTSIDE + 4, view = await agree();
    expect(view).toMatchObject({ why: "everyone", total: all, outside: 0, others: 0 }); expect(view.people).toHaveLength(MAX_OUTSIDE);
    await c.team(w.bob);
    expect(await agree()).toMatchObject({ why: "team", total: 1, outside: 1, others: all - 1 });
  }, 120_000);

  it("counts nobody as reached on a channel that the operator does not allow any more, or that is off", async () => {
    await c.link(slack, w.alice); await c.link(email, w.alice); await c.link(email, w.admin);
    const reached = async (allowed = ALLOWED) => { const view = await audience(w.admin, allowed); return [view!.outside, ...view!.people.filter(({ channels }) => channels.length).map(({ name, channels }) => `${name}: ${channels.join(", ")}`)]; };
    expect(await reached()).toEqual([2, "admin: email", "alice: slack, email"]);
    expect(await reached({ ...ALLOWED, emailHosts: [] })).toEqual([1, "alice: slack"]);
    await c.store.sql("update channels set state = 'off'");
    expect(await reached()).toEqual([0]);
  });

  it("is for people who may operate the agent, and names the teams only to administrators", async () => {
    const team = await c.team(w.bob), { name } = (await audience())!.choice!.team!;
    expect([(await audience())!.choice!.teams.map(({ id }) => id).includes(team), Object.keys((await audience(w.alice))!).includes("choice")]).toEqual([true, false]);
    expect(JSON.stringify(await audience(w.alice))).not.toContain(name);
    const one = await w.person(`one-skill-${randomUUID()}`), reader = await w.person(`reads-${randomUUID()}`), nobody = await w.person(`nobody-${randomUUID()}`);
    expect((await audience())!.skillOnly).toBe(false);
    await w.grant(one, "public"); await w.grant(reader, null, "read");
    expect((await audience())!.skillOnly, "they hear of some approvals, and are not in this list").toBe(true);
    for (const who of [one, reader]) await expect(audience(who)).rejects.toMatchObject({ status: 403 });
    expect([await audience(nobody), await audience(w.admin, ALLOWED, randomUUID()), await audience(w.admin, ALLOWED, "nope")]).toEqual([undefined, undefined, undefined]);
  });

  it("has nothing to say where no channel reaches people, unless a team is set that somebody may want to remove", async () => {
    expect([await audience(w.admin, NONE), await audience(w.admin, { ...NONE, webhook: true })]).toEqual([null, null]);
    await c.team(w.bob);
    expect(await audience(w.admin, NONE)).toMatchObject({ kinds: [], why: "team", outside: 0, choice: { team: { enabled: true } } });
  });

  it("says who was written to, when, and why not, and nothing else about them", async () => {
    for (const who of [w.admin, w.bob, w.carol]) await c.link(slack, who); await c.link(email, w.alice);
    const quiet = { from: `${String((c.clock.now().getUTCHours() + 23) % 24).padStart(2, "0")}:00`, to: `${String((c.clock.now().getUTCHours() + 5) % 24).padStart(2, "0")}:00`, timeZone: "UTC" };
    await c.store.run((channels) => channels.setQuietHours(w.org, w.carol.membershipId, quiet));
    const request = await asked(); await c.fan();
    const of = async (name: string) => (await told(w.bob, request.id))!.sent.find((row) => row.name === name);
    expect(await of("bob")).toEqual({ name: "bob", channel: "slack", version: 1, state: "waiting", sentAt: null, dueAt: expect.any(String), errorCode: null });
    // The first call is for one of the two whose message is due, and this person is gone there.
    c.slack.platform.fail("person-gone"); await c.deliver();
    const [gone, reached] = (await of("bob"))!.state === "sent" ? ["admin", "bob"] : ["bob", "admin"];
    expect(await of(gone!)).toEqual({ name: gone, channel: "slack", version: 1, state: "not_sent", sentAt: null, dueAt: null, errorCode: "person_gone" });
    expect(await of(reached!)).toEqual({ name: reached, channel: "slack", version: 1, state: "sent", sentAt: expect.any(String), dueAt: null, errorCode: null });
    const carol = (await of("carol"))!;
    expect(carol).toMatchObject({ state: "waiting", sentAt: null, errorCode: "quiet_hours" }); expect(carol.dueAt).toMatch(new RegExp(`T${quiet.to}:00`));
    expect(await of("alice"), "a mail names no version").toMatchObject({ channel: "email", version: null, state: "waiting", sentAt: null });
    c.pass(MINUTE); await c.deliver("email");
    expect(await of("alice")).toMatchObject({ channel: "email", version: null, state: "sent", sentAt: expect.any(String) });

    const view = JSON.stringify(await told(w.bob, request.id)), stored = await c.store.sql<{ click_key: string; id: string; account_id: string; messages_json: Array<{ message: string; conversation: string }> }>("select click_key, id, account_id, messages_json from channel_deliveries");
    for (const secret of [...stored.flatMap((row) => [row.click_key, row.id, row.account_id, ...row.messages_json.flatMap(({ message, conversation }) => [message, conversation])]), "U-bob", "U-admin", "alice@example.com"]) expect(view).not.toContain(secret);

    // A card that is out and waits for a change was sent all the same, and one that nobody needs any more is not a failure.
    await w.decide(w.bob, request, "reject"); await c.fan();
    expect(await of(reached!)).toMatchObject({ state: "sent", dueAt: expect.any(String) });
    c.pass(7 * HOUR); await c.deliver();
    expect([(await of(reached!))!.dueAt, (await of("carol"))!]).toMatchObject([null, { state: "not_needed", sentAt: null, dueAt: null }]);
  }, 120_000);

  it("says when everyone else is told, only while that will happen", async () => {
    await c.link(slack, w.bob); await c.team(w.bob);
    const [delegated, decided, ranOut] = [await asked(), await asked(), await asked()]; await c.fan();
    const later = async (id: string) => (await told(w.bob, id))!.everyoneElseAt;
    expect(Math.round((Date.parse((await later(delegated.id))!) - Date.now()) / MINUTE)).toBe(60);
    await w.decide(w.bob, delegated, "delegate", { delegateMembershipId: w.carol.membershipId }); await w.decide(w.bob, decided, "reject"); await w.runOut(ranOut.id);
    expect([await later(delegated.id), await later(decided.id), await later(ranOut.id)], "assigned, decided, and run out before a worker closed it").toEqual([null, null, null]);
    const open = await asked(); await c.fan(); c.pass(HOUR + MINUTE); await c.fan();
    expect(await later(open.id), "it happened").toBeNull();
  });

  it("is for people who may operate the agent, and has nothing to say without channels", async () => {
    const request = await asked(), reader = await w.person(`looks-${randomUUID()}`), nobody = await w.person(`none-${randomUUID()}`); await w.grant(reader, null, "read");
    await expect(told(reader, request.id)).rejects.toMatchObject({ status: 403 });
    expect([await told(nobody, request.id), await told(w.admin, randomUUID()), await told(w.admin, "nope")]).toEqual([undefined, undefined, undefined]);
    expect([await told(w.bob, request.id, NONE), await told(w.bob, request.id)]).toEqual([null, { sent: [], everyoneElseAt: null }]);
    await c.link(slack, w.bob); await c.fan();
    expect((await told(w.bob, request.id, NONE))!.sent, "what was sent stays on record").toHaveLength(1);
  });
});
