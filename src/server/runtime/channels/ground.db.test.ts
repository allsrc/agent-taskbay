import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { asking, onEachDatabase, pause, working, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { MembershipEntity } from "../../adapters/db/entities";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { fakeChannel, type FakeChannel } from "../../adapters/testing/fake-channel";
import type { PersonActor } from "../../application/ports/actor";
import { CHANNEL_INBOUND_TOPIC, type ChannelPorts, type Inbound, type SignedRequest } from "../../application/ports/channels";
import { RateLimitError } from "../../application/ports/rate-limit";
import { channelSecretPlace } from "../../application/ports/secret-box";
import { eventDigest, factId, unansweredId } from "../../application/services/event-identity";
import { refusalOf } from "../../application/services/decisions";
import { channelAllowed } from "../../application/services/channels/channel-config";
import { ChannelInbox } from "../../application/services/channels/inbox";
import { openChannel } from "../../application/services/channels/wiring";
import { cardView } from "../../domain/card-view";
import { kindAllowed, type ChannelKind, type ChannelRecord, type Json, type MessageRef, type ShareAction } from "../../domain/channel-model";
import type { JsonValue } from "../../domain/persistence-model";
import { createDecisionService } from "../decisions";
import { reportRefusedRequest } from "../worker-report";
import { channelInbox, receiveChannelRequest } from "./inbox";
import { channelUnitOfWork } from "./ports";
import { channelAdapters, channelWiring } from "./wiring";

/**
 * The contracts of the channels at work, before the services exist: planned, sent, pressed, saved, decided and shown again, with nothing but
 * the ports, the repository, the rules and the fake platform. The two loops below are as short as the contracts allow.
 */
onEachDatabase("one approval through a channel", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, fake: FakeChannel, slack: ChannelRecord, store: ReturnType<typeof channelStore>;
  const work = <T>(run: (ports: ChannelPorts) => Promise<T>) => channelUnitOfWork({ orm: w.orm }).run(run);
  const box = new VaultSecretBox(), allowed = { webhook: false, slack: true, teams: false, emailHosts: [], testOrigin: null };
  /** The channel for one job. */
  const opening = async (record: ChannelRecord) => { const opened = await openChannel(record, { secrets: box, origin: "https://taskbay.test", allowed }); if (typeof opened === "string") throw new Error(opened); return opened; };
  let clock = Date.now();
  const now = () => new Date(clock += 2000);

  beforeAll(async () => { ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", ""); vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "ab".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "k");
    for (const table of ["channel_deliveries", "channel_accounts", "channels"]) await store.sql(`delete from ${table}`);
    clock = Date.now();
    fake = fakeChannel("slack", { people: { bob: "U-BOB", carol: "U-CAROL", alice: "U-ALICE" } });
    const id = randomUUID();
    slack = await store.channel("slack", { id, config: fake.channel.config, secret: await box.seal(channelSecretPlace({ organizationId: w.org, id }), fake.channel.secret) });
    await w.orm.em.fork().nativeUpdate(MembershipEntity, { organizationId: w.org }, { signedInAt: new Date() });
    await share("stated");
  });
  const share = (shareAction: ShareAction) => w.orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, { shareAction }, new Date()));

  /** Alice starts a task, and the agent asks for an approval. */
  const asked = async (risk = "medium") => { const id = `ch-${randomUUID()}`; await w.send(w.alice, "start"); await w.run(asking(id, "Refund order 1234", { risk })); return w.latest(id).then((request) => request!); };
  const plan = (requestId: string, people: PersonActor[], revision = 1) => work(async ({ channels }) => {
    const links = await channels.destinations(w.org, people.map((person) => person.membershipId));
    return channels.plan(links.map(({ channelId, accountId }) => store.card({ channelId, accountId }, requestId, { revision })), new Date());
  });
  /** What the delivery loop does: take one, read everything again, call for every copy, settle once. `settles` false: the worker goes away after its first call. */
  const deliver = async (settles = true) => {
    for (let at = now(), sent = 0; ; at = now(), sent++) {
      if (sent > 20) throw new Error("The same cards are sent again and again.");
      const [taken] = await work(({ channels }) => channels.claim("slack", "worker", at, new Date(at.getTime() + 60_000), { pace: fake.adapter.pace, notices: 1 }));
      if (!taken) return sent;
      const { facts, channel } = await work(async (ports) => ({ facts: (await ports.cardFacts(taken, new Date()))!, channel: (await ports.channels.findById(taken.channelId))! }));
      const { adapter } = fake, opened = await opening(channel);
      const card = cardView(facts, { shows: adapter.chat!.shows, origin: opened.origin, now: new Date() }), signal = new AbortController().signal;
      const address = (await work(({ channels }) => channels.findAccount(w.org, taken.accountId)))!.address!;
      let message: MessageRef | null = null;
      for (const result of taken.messages.length ? await Promise.all(taken.messages.map((copy) => adapter.chat!.update(opened, copy, card, signal))) : [await adapter.chat!.post(opened, address, card, signal)]) {
        if (result.kind !== "sent") throw new Error(result.kind);
        message = result.message;
      }
      if (!settles) { clock += 60_000; return sent; }
      // Once for the row, and not for each copy: with the first one the claim is over.
      await work(({ channels }) => channels.settle("worker", taken, { row: { status: "sent", shown: eventDigest(card as unknown as JsonValue), message: message! } }, at));
    }
  };
  const card = (person: string) => fake.platform.messages().findLast(({ ref }) => ref.conversation === `D-${person}`)!;
  /** What the web process does with a request: prove it and save it. */
  const receive = async (request: SignedRequest) => {
    const inbound = await fake.adapter.chat!.receive(await opening(slack), request, new Date());
    if (inbound.kind !== "click") return false;
    const id = factId(CHANNEL_INBOUND_TOPIC, slack.id, inbound.delivery), at = new Date();
    return work(({ outbox }) => outbox.enqueueOnce({ id, organizationId: w.org, topic: CHANNEL_INBOUND_TOPIC, aggregateType: "channel", aggregateId: slack.id, orderingKey: inbound.clickKey, payloadJson: inbound as unknown as JsonValue,
      availableAt: at, attempts: 0, status: "pending", leaseOwner: null, leaseUntil: null, lastError: null, createdAt: at, processedAt: null }));
  };
  /** What the worker does with a saved press. */
  const act = async () => {
    const at = new Date(), claimed = await work(({ outbox }) => outbox.claim(CHANNEL_INBOUND_TOPIC, "worker", at, new Date(at.getTime() + 60_000)));
    if (!claimed) return undefined;
    const press = claimed.message.payloadJson as unknown as Extract<Inbound, { kind: "click" }>, clickId = claimed.message.id;
    const { delivery, account, person } = await work(async (ports) => {
      const delivery = (await ports.channels.byClickKey(slack.id, press.clickKey))!, account = (await ports.channels.findAccount(w.org, delivery.accountId))!;
      return { delivery, account, person: await ports.person(w.org, account.membershipId, "slack") };
    });
    expect(account.externalId).toBe(press.externalId);
    const answer = await createDecisionService(w.options).decide({ principal: person!, requestId: delivery.requestId!, outcome: press.approve ? "approve" : "reject", rationale: press.reason, expectedRevision: press.revision,
      idempotencyKey: `click:${clickId}`, evidence: { clickId, channelId: slack.id, externalId: press.externalId } }).then((result) => result.kind, refusalOf);
    await work(async ({ channels, outbox }) => { await channels.refreshRequest(w.org, delivery.requestId!, new Date()); await channels.answered(delivery.id, null, press.message, new Date());
      await outbox.finish(clickId, w.org, "worker", new Date(), { status: "processed", availableAt: at, processedAt: new Date(), lastError: null }); });
    return answer;
  };

  it("is planned, sent, pressed, decided and shown again", async () => {
    await store.linked(slack.id, w.bob.membershipId, "U-BOB"); await store.linked(slack.id, w.carol.membershipId, "U-CAROL"); await store.linked(slack.id, w.alice.membershipId, "U-ALICE");
    const request = await asked();
    expect((await plan(request.id, [w.alice, w.bob, w.carol])).size).toBe(0);
    expect(await deliver()).toBe(3);
    expect(card("U-BOB")).toMatchObject({ buttons: ["approve", "reject", "open"], text: expect.stringContaining("Yes: Refund order 1234") });
    expect(card("U-ALICE"), "she started the work").toMatchObject({ buttons: ["open"], text: expect.stringContaining("You started this work") });

    const press = fake.platform.press(card("U-BOB").ref, "approve");
    expect([await receive(press), await receive(press)], "a repeat is saved once").toEqual([true, false]);
    expect([await act(), await act()]).toEqual(["decided", undefined]);
    expect(await deliver()).toBe(3);
    for (const person of ["U-BOB", "U-CAROL", "U-ALICE"]) expect(card(person), person).toMatchObject({ buttons: ["open"], text: expect.stringMatching(/^Approved\n[^]*By\nbob/) });
    expect(fake.platform.messages().length, "changed, not sent again").toBe(3);
    expect(await work(({ channels }) => channels.told(w.org, request.id))).toMatchObject([{ status: "sent" }, { status: "sent" }, { status: "sent" }]);

    // The agent refuses the text: the same cards say so.
    await w.run(new Error("connection broke"));
    await work(({ channels }) => channels.refreshRequest(w.org, request.id, new Date()));
    await deliver();
    expect(card("U-CAROL").text).toContain("The agent may not have received this.");
  });

  it("corrects both copies of a card that was sent twice, and then comes to rest", async () => {
    await store.linked(slack.id, w.bob.membershipId, "U-BOB");
    const request = await asked();
    await plan(request.id, [w.bob]);
    await deliver(false);
    expect(await deliver(), "the next worker knows nothing of the first card").toBe(1);
    const copies = () => fake.platform.messages();
    expect(copies().map(({ buttons }) => buttons.length)).toEqual([3, 3]);
    await receive(fake.platform.press(copies()[0]!.ref, "approve"));
    expect(await act()).toBe("decided");
    expect([await deliver(), await deliver()]).toEqual([1, 0]);
    for (const copy of [0, 1]) expect(copies()[copy], `copy ${copy}`).toMatchObject({ buttons: ["open"], text: expect.stringMatching(/^Approved\n/) });
    expect(copies().length).toBe(2);
  });

  it("does not count a press that somebody was faster than, and sends a new card for a new version", async () => {
    await store.linked(slack.id, w.bob.membershipId, "U-BOB"); await store.linked(slack.id, w.carol.membershipId, "U-CAROL");
    const request = await asked();
    await plan(request.id, [w.bob, w.carol]); await deliver();
    const early = card("U-CAROL");
    await createDecisionService(w.options).revise({ principal: w.alice, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, but only 20 EUR" } });
    await receive(fake.platform.press(early.ref, "approve"));
    expect(await act()).toBe("outdated");
    await plan(request.id, [w.bob, w.carol], 2); await deliver();
    expect(fake.platform.messages().find(({ ref }) => ref.message === early.ref.message)).toMatchObject({ buttons: ["open"], text: expect.stringContaining("Replaced by a newer version") });
    expect(card("U-CAROL")).toMatchObject({ buttons: ["approve", "reject", "open"], text: expect.stringContaining("only 20 EUR") });
    await receive(fake.platform.press(card("U-BOB").ref, "reject", { reason: "Still too much" })); await receive(fake.platform.press(card("U-CAROL").ref, "approve"));
    expect([await act(), await act()]).toEqual(["decided", "closed"]);
    await deliver();
    expect(card("U-CAROL").text).toMatch(/^Rejected\n[^]*By\nbob/);
  });

  it("takes text and buttons back when access, the link or the switch is gone", async () => {
    const bob = await store.linked(slack.id, w.bob.membershipId, "U-BOB"); await store.linked(slack.id, w.carol.membershipId, "U-CAROL");
    const request = await asked();
    await plan(request.id, [w.bob, w.carol]); await deliver();
    const again = async () => { await work(({ channels }) => channels.refreshRequest(w.org, request.id, new Date())); await deliver(); };
    await share("never"); await again();
    expect(card("U-BOB")).toMatchObject({ buttons: ["open"], text: expect.not.stringContaining("Refund") });
    await share("stated"); await again();
    expect(card("U-BOB").buttons.length).toBe(3);
    // A removed agent keeps its grants and its open approvals.
    const agent = async (enabled: boolean) => { await store.sql("update agents set enabled = ? where id = ?", [enabled, w.agentId]); await again(); };
    await agent(false);
    expect(card("U-BOB")).toMatchObject({ buttons: ["open"], text: expect.not.stringContaining("Refund") });
    await agent(true); await store.sql("update memberships set signed_in_at = now() - interval '15 days' where id = ?", [w.carol.membershipId]); await again();
    expect([card("U-BOB").buttons.length, card("U-CAROL").text]).toEqual([3, expect.stringContaining("You have not signed in to Agent Taskbay for two weeks.")]);
    await work(({ channels }) => channels.endLinks([bob], new Date()));
    await deliver();
    expect(card("U-BOB")).toMatchObject({ buttons: ["open"], text: expect.not.stringMatching(/Refund|Agent\n/) });
    await w.enabled(w.carol, false); await again(); await w.enabled(w.carol, true);
    expect(card("U-CAROL").text).toContain("This is no longer shown here.");
    await store.sql("update channels set state = 'closing', heard_at = null"); await again();
    expect(card("U-CAROL").buttons).toEqual(["open"]);
  });

  it("says who asked and who wrote the version, with the names of the approval page", async () => {
    const shown = async (person: PersonActor, requestId: string, revision: number) => { const account = await store.linked(slack.id, person.membershipId, `U-${randomUUID()}`);
      return work(async (ports) => { await ports.channels.plan([store.card({ channelId: slack.id, accountId: account }, requestId, { revision })], new Date());
        const [row] = await ports.channels.claim("slack", "w", now(), new Date(clock + 3_600_000), { pace: fake.adapter.pace, notices: 1 }); const facts = (await ports.cardFacts(row!, new Date()))!; return [facts.requestedBy, facts.writtenBy]; }); };
    const agents = await asked();
    expect(await shown(w.bob, agents.id, 1)).toEqual([null, null]);
    await createDecisionService(w.options).revise({ principal: w.alice, requestId: agents.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, but only 20 EUR" } });
    expect(await shown(w.carol, agents.id, 2)).toEqual([null, "alice"]);
    await w.observe(working("named-chat"));
    const theirs = await w.propose(w.alice, "named-chat", "x");
    expect(await shown(await w.operator(`names-${randomUUID()}`), theirs.id, 1)).toEqual(["alice", "alice"]);
    expect(await shown(await w.person(`strange-${randomUUID()}`), theirs.id, 1), "nobody is named to somebody who may not read it").toEqual([null, null]);
  });

  it("says why somebody may not decide", async () => {
    const reader = await w.person(`reader-${randomUUID()}`); await w.grant(reader, null, "read");
    const why = async (person: PersonActor, requestId: string) => { const account = await store.linked(slack.id, person.membershipId, `U-${randomUUID()}`);
      return work(async (ports) => { const delivery = store.card({ channelId: slack.id, accountId: account }, requestId); await ports.channels.plan([delivery], new Date());
        const [row] = await ports.channels.claim("slack", "w", now(), new Date(clock + 3_600_000), { pace: fake.adapter.pace, notices: 1 }); return (await ports.cardFacts(row!, new Date()))?.person; }); };
    await w.observe(working("assigned-chat"));
    const request = await w.propose(w.alice, "assigned-chat", "x", { assignedMembershipId: w.bob.membershipId });
    expect(await why(w.carol, request.id)).toEqual({ why: "This is assigned to someone else." });
    expect(await why(reader, (await asked()).id)).toMatchObject({ why: "You can read this, but not decide it." });
    expect(await why(await w.person(`stranger-${randomUUID()}`), request.id)).toBeNull();
    await w.orm.em.fork().nativeUpdate(MembershipEntity, { id: w.admin.membershipId }, { signedInAt: new Date() });
    expect(await why(w.admin, request.id), "an administrator may").toEqual({ why: null });
  });

  it("knows whether a notice is still worth sending", async () => {
    const bob = await store.linked(slack.id, w.bob.membershipId, "U-BOB"), stranger = await store.linked(slack.id, (await w.person(`without-${randomUUID()}`)).membershipId, "U-STRANGER"), request = await asked();
    const notice = async (kind: string, taskId: string | null, subjectId: string | null = null, account = bob) => { const id = randomUUID();
      await store.sql("insert into notifications (id, organization_id, kind, task_id, subject_id, title, body, link, created_at) values (?, ?, ?, ?, ?, 'T', 'B', '/', now())", [id, w.org, kind, taskId, subjectId]);
      return work(async (ports) => { await ports.channels.plan([{ ...store.card({ channelId: slack.id, accountId: account }, id), kind: "notice", notificationId: id, requestId: null, revision: null }], new Date());
        const [row] = await ports.channels.claim("slack", "w", now(), new Date(clock + 3_600_000), { pace: fake.adapter.pace, notices: 1 });
        await ports.channels.settle("w", row!, { row: { status: "skipped" } }, now()); return ports.notice(row!); }); };
    expect(await notice("test", null)).toMatchObject({ title: "T", stillUseful: true, agent: null });
    expect(await notice("test", null)).toMatchObject({ approval: null });
    expect(await notice("approval.requested", request.taskId, request.id)).toMatchObject({ stillUseful: true, agent: { name: "Agent", shareAction: "stated" }, approval: { risk: "medium", expiresAt: request.expiresAt } });
    expect(await notice("approval.requested", request.taskId, request.id, stranger), "no grant").toMatchObject({ stillUseful: false, agent: null, approval: null });
    expect(await notice("task.assigned", request.taskId), "it is not his").toMatchObject({ stillUseful: false, approval: null });
    expect(await notice("task.escalated", request.taskId)).toMatchObject({ stillUseful: true });
    await w.decide(w.carol, request, "reject"); await pause();
    expect(await notice("approval.expiring", request.taskId, request.id)).toMatchObject({ stillUseful: false });
    expect(await notice("approval.decided", request.taskId, request.id), "it only tells").toMatchObject({ stillUseful: true });
    await w.enabled(w.bob, false);
    expect(await notice("approval.decided", request.taskId, request.id)).toMatchObject({ stillUseful: false, agent: null, approval: null });
    await w.enabled(w.bob, true);
  });

  it("knows when everyone else is told about a version, until that has happened", async () => {
    const requestId = randomUUID(), due = new Date(Date.now() + 1_800_000), id = unansweredId(requestId, 2);
    const event = { id, organizationId: w.org, topic: "test.waiting", aggregateType: "notification", aggregateId: requestId, orderingKey: null, payloadJson: {}, availableAt: due, attempts: 0, status: "pending" as const, leaseOwner: null, leaseUntil: null, lastError: null, createdAt: new Date(), processedAt: null };
    const when = (revision: number, organizationId = w.org) => work((ports) => ports.everyoneElseAt(organizationId, requestId, revision));
    expect(await when(2)).toBeNull();
    expect([await work(({ outbox }) => outbox.enqueueOnce(event)), await work(({ outbox }) => outbox.enqueueOnce(event))]).toEqual([true, false]);
    expect([await when(2), await when(1), await when(2, randomUUID())]).toEqual([due, null, null]);
    for (const [status, expected] of [["processing", due], ["processed", null], ["failed", null]] as const) { await store.sql("update outbox_messages set status = ? where id = ?", [status, id]); expect(await when(2), status).toEqual(expected); }
  });

  it("opens no channel that is not allowed any more and no secret that was copied from another row, and has no adapter for what the operator did not open", async () => {
    const open = (record: ChannelRecord, operator = allowed) => openChannel(record, { secrets: box, origin: "", allowed: operator });
    expect([await open({ ...slack, id: randomUUID() }), await open(slack, { ...allowed, slack: false }), await open({ ...slack, config: { receive: "pigeon" } })]).toEqual(["secret_unreadable", "not_allowed", "not_allowed"]);
    expect(await open({ ...slack, secret: null })).toMatchObject({ id: slack.id, secret: {} });
    expect(channelAdapters({ ...allowed, webhook: true, slack: false })).toEqual({ slack: undefined, teams: undefined, email: undefined });
    vi.stubEnv("A2A_CHANNELS", "");
    expect(channelWiring("channel-delivery", { orm: w.orm })).toMatchObject({ as: { kind: "system", reason: "channel-delivery" }, allowed: { slack: false } });
    expect(channelWiring("channel-delivery", { orm: w.orm, allowed }).allowed).toBe(allowed);
  });

  it("allows a channel that was forgotten like its kind, so that it can be set up again", async () => {
    const config: Record<ChannelKind, Json> = { slack: fake.channel.config, webhook: { url: "https://hooks.example.com/x" }, teams: fakeChannel("teams").channel.config, email: fakeChannel("email").channel.config };
    const all = { webhook: true, slack: true, teams: true, emailHosts: ["smtp.example.com"], testOrigin: null }, none = { webhook: false, slack: false, teams: false, emailHosts: [], testOrigin: null };
    for (const kind of Object.keys(config) as ChannelKind[]) {
      const stored = kind === "slack" ? slack : await store.channel(kind, { config: config[kind] });
      await store.sql("update channels set state = 'off' where id = ?", [stored.id]);
      const forgotten = await work(async ({ channels }) => { await channels.forget(stored.id, new Date()); return (await channels.find(w.org, kind))!; });
      expect([forgotten.config, channelAllowed(all, stored), channelAllowed(all, forgotten), channelAllowed(none, forgotten), kindAllowed(all, kind)], kind).toEqual([{}, true, true, false, true]);
    }
  });

  it("gives the workers and the route the inbox of the channels", async () => {
    vi.stubEnv("A2A_CHANNELS", "");
    const inbox = channelInbox({ orm: w.orm, allowed });
    expect(inbox).toBeInstanceOf(ChannelInbox);
    expect(Reflect.get(inbox, "wiring"), "a refused request shows in the metrics").toMatchObject({ refused: reportRefusedRequest });
    await expect((async () => receiveChannelRequest(slack.id, fake.platform.press({ conversation: "D", message: "1" }, "approve")))()).rejects.toThrow("not written yet");
  });

  it("sends three link codes an hour to one outside account, and says how long to wait after that", async () => {
    const { limitCodes } = channelWiring("channel-delivery", { orm: w.orm, allowed });
    for (let code = 0; code < 3; code++) await limitCodes(slack.id, "U-BOB");
    await limitCodes(slack.id, "U-CAROL");
    const error = await limitCodes(slack.id, "U-BOB").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((error as RateLimitError).retryAfterMs).toBeGreaterThan(3_500_000); expect((error as RateLimitError).message).toBe("Too many requests. Try again in 60 minutes.");
  });
});
