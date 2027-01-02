import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, vi } from "vitest";
import { asking, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { DecisionEntity, MembershipEntity, OutboxMessageEntity, SecurityAuditEntity, TaskCommandEntity } from "../../adapters/db/entities";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { fakeChannel, type FakeChannel } from "../../adapters/testing/fake-channel";
import type { PersonActor } from "../../application/ports/actor";
import { CHANNEL_INBOUND_TOPIC, type Adapters, type ChannelPorts, type ChannelUnitOfWork } from "../../application/ports/channels";
import { channelSecretPlace } from "../../application/ports/secret-box";
import { ChannelInbox, type InboxWiring } from "../../application/services/channels/inbox";
import { openChannel } from "../../application/services/channels/wiring";
import { cardView } from "../../domain/card-view";
import type { ChannelRecord, ChannelsAllowed, MessageRef, ShareAction } from "../../domain/channel-model";
import { createDecisionService } from "../decisions";
import { pressRateLimit } from "../rate-limit";
import { ChannelList } from "./list";
import { channelUnitOfWork } from "./ports";
import { channelWiring } from "./wiring";

export const ORIGIN = "https://taskbay.test";
export const ALLOWED: ChannelsAllowed = { webhook: false, slack: true, teams: false, emailHosts: [], testOrigin: null };
export const adaptersOf = (fake: FakeChannel): Adapters => ({ slack: fake.adapter, teams: undefined, email: undefined });
type Card = ReturnType<FakeChannel["platform"]["messages"]>[number];

/** Cards on the fake platform, presses on them, and the inbox that receives and acts on them, for the suites about presses. */
export function pressSuite(open: () => Promise<{ world: ApprovalWorld; close: () => Promise<void> }>) {
  let w: ApprovalWorld, close: () => Promise<void>, fake: FakeChannel, slack: ChannelRecord, store: ReturnType<typeof channelStore>, list: ChannelList, refused: string[];
  const work = <T>(run: (ports: ChannelPorts) => Promise<T>) => channelUnitOfWork({ orm: w.orm }).run(run);
  const box = new VaultSecretBox();
  let clock = Date.now();

  beforeAll(async () => { ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", ""); vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "ab".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "k"); vi.stubEnv("A2A_AUTH_ORIGIN", ORIGIN);
    for (const table of ["channel_deliveries", "channel_accounts", "channels", "security_rate_buckets", `outbox_messages where topic = '${CHANNEL_INBOUND_TOPIC}'`]) await store.sql(`delete from ${table}`);
    await w.tidy();
    fake = fakeChannel("slack", { people: { bob: "U-BOB", carol: "U-CAROL", alice: "U-ALICE" } });
    slack = await channelOf(w.org);
    list = new ChannelList(() => work(({ channels }) => channels.all())); refused = [];
    await w.orm.em.fork().nativeUpdate(MembershipEntity, { organizationId: w.org }, { signedInAt: new Date(), enabled: true });
    await share("stated");
    clock = Date.now();
  });
  /** A channel that talks to the fake, also of another organization. */
  const channelOf = async (organizationId: string, over: Partial<ChannelRecord> = {}) => { const id = randomUUID();
    return channelStore(w.orm, organizationId).channel("slack", { id, config: fake.channel.config, secret: await box.seal(channelSecretPlace({ organizationId, id }), fake.channel.secret), ...over }); };
  const share = (shareAction: ShareAction) => w.orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, { shareAction }, new Date()));

  const inbox = (over: Partial<InboxWiring> = {}) => new ChannelInbox({ ...channelWiring("channel-inbound", { orm: w.orm, adapters: adaptersOf(fake), allowed: ALLOWED }), channels: list, decisions: createDecisionService(w.options),
    limit: (channelId, externalId) => pressRateLimit(channelId, externalId, w.orm), refused: (kind) => { refused.push(kind); }, ...over });
  /** The process of a worker that is gone at this moment: nothing it does after that reaches the database, and what it had not finished is undone. */
  const dying = (at: "before the look" | "before the decision" | "after the decision" | "while it notes the end"): Pick<InboxWiring, "work" | "decisions"> => {
    let runs = 0, gone = false;
    const real = createDecisionService(w.options), end = (): never => { gone = true; throw new Error("The process is gone."); };
    const run: ChannelUnitOfWork["run"] = (job) => { const step = ["take", "look", "note"][runs++];
      if (gone || (at === "before the look" && step === "look") || (at === "after the decision" && step === "note")) return Promise.reject(new Error("The process is gone.")).finally(() => { gone = true; });
      return work(async (ports) => { const result = await job(ports); return at === "while it notes the end" && step === "note" ? end() : result; }); };
    return { work: { run }, decisions: { decide: async (input) => at === "before the decision" ? end() : real.decide(input) } };
  };

  /** Alice starts a task, and the agent asks for an approval. */
  const asked = async ({ risk = "medium", contextId }: { risk?: string; contextId?: string } = {}) => { const id = `press-${randomUUID()}`; await w.send(w.alice, "start", contextId ? { contextId } : {}); await w.run(asking(id, "Refund order 1234", { risk, contextId })); return (await w.latest(id))!; };
  /** Sends what waits: new cards and changed ones. Nobody gets two within a second, so its clock runs ahead. */
  const deliver = async () => {
    for (;;) {
      const now = new Date(clock += 2000), [taken] = await work(({ channels }) => channels.claim("slack", "deliverer", now, new Date(clock + 60_000), { pace: fake.adapter.pace, notices: 1 }));
      if (!taken) return;
      const facts = (await work((ports) => ports.cardFacts(taken, new Date())))!, opened = await openChannel(slack, { secrets: box, origin: ORIGIN, allowed: ALLOWED });
      if (typeof opened === "string") throw new Error(opened);
      const view = cardView(facts, { shows: fake.adapter.chat!.shows, origin: ORIGIN, now: new Date() }), signal = new AbortController().signal, account = await work(({ channels }) => channels.findAccount(w.org, taken.accountId));
      const message = taken.messages[0];
      for (const copy of taken.messages) await fake.adapter.chat!.update(opened, copy, view, signal);
      const sent = message ? undefined : await fake.adapter.chat!.post(opened, account!.address!, view, signal);
      await work(({ channels }) => channels.settle("deliverer", taken, { row: { status: "sent", message: message ?? (sent?.kind === "sent" ? sent.message! : undefined) } }, now));
    }
  };
  /** Cards for these people, who are linked to `U-<NAME>`, on the fake platform. */
  const send = async (requestId: string, people: PersonActor[], revision = 1) => {
    const links = await work(({ channels }) => channels.accountsOf(w.org, people.map((person) => person.membershipId)));
    await work(({ channels }) => channels.plan(links.filter(({ state }) => state === "linked").map(({ id }) => store.card({ channelId: slack.id, accountId: id }, requestId, { revision })), new Date()));
    await deliver();
  };
  const link = (person: PersonActor, externalId = `U-${person.displayName.toUpperCase()}`) => store.linked(slack.id, person.membershipId, externalId);
  const card = (person: string) => fake.platform.messages().findLast(({ ref }) => ref.conversation === `D-${person}`)!;
  const rowOf = (on: Card) => work(({ channels }) => channels.byClickKey(slack.id, on.sent.match(/^([0-9a-f-]{36})\.\d+$/m)![1]!)).then((row) => row!);
  /** The same card somewhere else, such as one that somebody forwarded. The platform gives the copy the buttons of the first. */
  const copied = (on: Card, conversation: string): MessageRef => ({ conversation, message: on.ref.message });

  /** The platform calls the address of the channel. */
  const press = async (on: { ref: MessageRef }, button: "approve" | "reject" = "approve", options: { by?: string; reason?: string } = {}) => {
    const answer = await inbox().receive(slack.id, fake.platform.press(on.ref, button, options));
    expect(answer, "never more than that it arrived").toEqual({ status: 200, body: null });
  };
  /** A worker that acts until nothing waits. Answers how many presses that were. */
  const act = async (with_ = inbox()) => { let acted = 0; while (await with_.runOne(new AbortController().signal)) acted++; return acted; };

  const saved = () => w.orm.em.fork().find(OutboxMessageEntity, { topic: CHANNEL_INBOUND_TOPIC }, { orderBy: { createdAt: "asc", id: "asc" } });
  const ofPress = <Row extends { eventKey: string }>(rows: Row[], ids: string[]) => rows.filter(({ eventKey }) => ids.includes(eventKey.replace(/^click:/, "")));
  /** Everything that came of the saved presses about a request, or about a card that nobody knows. */
  const became = async (requestId: string) => {
    const em = w.orm.em.fork(), rows = await saved(), ids = rows.map(({ id }) => id), decisions = await em.find(DecisionEntity, { requestId }, { orderBy: { createdAt: "asc" } });
    const refusals = ofPress(await em.find(SecurityAuditEntity, { action: "channel.click_refused" }, { orderBy: { createdAt: "asc" } }), ids).filter(({ targetId, taskId }) => targetId === requestId || !taskId);
    const events = await em.find(OutboxMessageEntity, { topic: "notification.event", aggregateId: requestId }, { orderBy: { createdAt: "asc" } });
    return { status: (await w.request(requestId)).status, decisions: decisions.map(({ outcome }) => outcome), commands: await em.count(TaskCommandEntity, { idempotencyKey: { $in: decisions.map(({ id }) => `decision:${id}`) } }),
      refusals: refusals.map(({ dataJson }) => (dataJson as { refusal: string }).refusal), recorded: events.map(({ payloadJson }) => payloadJson as { kind: string; detail?: string }).filter(({ kind }) => kind === "approval.recorded").map(({ detail }) => detail),
      waiting: rows.filter(({ status }) => status !== "processed").length };
  };
  /** One press of this button, and what came of it, in one word: the decision, or why it did not count. */
  const pressed = async (on: Card, button: "approve" | "reject" = "approve", options: { by?: string; reason?: string } = {}) => {
    await press(on, button, options);
    expect(await act()).toBe(1);
    const [last] = (await saved()).slice(-1), em = w.orm.em.fork(), key = `click:${last!.id}`;
    expect(last).toMatchObject({ status: "processed", leaseOwner: null, lastError: null });
    const decision = await em.findOne(DecisionEntity, { idempotencyKey: key }), refusal = await em.findOne(SecurityAuditEntity, { eventKey: key });
    expect([decision, refusal].filter(Boolean).length, "on record once").toBe(1);
    return decision ? decision.outcome : (refusal!.dataJson as { refusal: string }).refusal;
  };
  /** Makes every saved press older than it is. */
  const age = (ms: number) => store.sql(`update outbox_messages set created_at = created_at - ? * interval '1 millisecond' where topic = '${CHANNEL_INBOUND_TOPIC}'`, [ms]);
  /** What a worker that went away had taken is free again, and what waits for another try is due. */
  const again = () => store.sql(`update outbox_messages set lease_until = case when status = 'processing' then now() - interval '1 second' end, available_at = now() - interval '1 second' where topic = '${CHANNEL_INBOUND_TOPIC}' and status in ('pending', 'processing')`);

  return { get w() { return w; }, get fake() { return fake; }, get slack() { return slack; }, get store() { return store; }, get refused() { return refused; }, box, work, inbox, dying, channelOf, share, asked, deliver, send, link, card, rowOf, copied, press, act, saved, became, pressed, age, again,
    useList: (next: ChannelList) => { list = next; } };
}
