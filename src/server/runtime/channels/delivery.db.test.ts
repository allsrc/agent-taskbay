import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { onEachDatabase, working, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import type { ChannelAdapter, ChannelPorts } from "../../application/ports/channels";
import { sendCode } from "../../application/services/channels/code-delivery";
import type { ChannelRecord, DeliveryRecord, MessageRef } from "../../domain/channel-model";
import { HOUR, MINUTE, SECOND, channelEnvironment, channelWorld, type ChannelWorld } from "./channels.test.support";
import { createChannelDelivery, deleteOldMessages } from "./delivery";
import { createChannelHealth } from "./health";
import { channelDatabaseFamilies, ormQuery } from "../metrics";

vi.mock("../../application/services/channels/code-delivery", () => ({ sendCode: vi.fn() }));

/** What becomes of a message, whatever the platform, the database or this process does. */
onEachDatabase("sending a message", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord, logged: MockInstance<typeof console.error>;
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  // The mock keeps the answers that nobody asked for, also from the other database, until it is reset.
  beforeEach(async () => { channelEnvironment(); vi.restoreAllMocks(); vi.mocked(sendCode).mockReset(); logged = vi.spyOn(console, "error").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); await w.tidy(); c = await channelWorld(w); slack = await c.open("slack"); });

  const state = async () => { const { state, problem, failures } = await c.channelNow(slack.id); return { state, problem, failures }; };
  const row = async (who = "bob") => (await c.rows()).filter((found) => found.who === who).at(-1)!;
  const events = async (kind: string) => (await c.store.sql<{ to: string | null; detail: string | null }>("select payload_json->>'toMembershipId' as to, payload_json->>'detail' as detail from outbox_messages where topic = 'notification.event' and payload_json->>'subjectId' = ? and payload_json->>'kind' = ? order by created_at", [slack.id, kind]));
  const audited = async () => (await c.store.sql<{ action: string; data_json: Record<string, unknown> }>("select action, data_json from security_audit_events where target_id = ? order by created_at", [slack.id])).map(({ action, data_json }) => [action, data_json.problem]);
  /** The same services with one thing changed. */
  const delivery = (change: Partial<ChannelAdapter> | ((adapter: ChannelAdapter) => ChannelAdapter)) => createChannelDelivery({ ...c.options, adapters: { ...c.options.adapters, slack: typeof change === "function" ? change(c.slack.adapter) : { ...c.slack.adapter, ...change } } });
  const posting = (post: NonNullable<ChannelAdapter["chat"]>["post"]) => delivery((adapter) => ({ ...adapter, chat: { ...adapter.chat!, post } }));
  /** One card for bob. */
  const carded = async (title?: string) => { const request = await c.asked(title); await c.fan(); return request; };

  /**
   * A worker that dies: from its `after`th transaction on, nothing of it is heard again. Resolves when it is dead. The steps are: take the message,
   * read everything, call the platform, settle.
   */
  const dies = async (after: number, adapter: ChannelAdapter = c.slack.adapter) => {
    const worker = createChannelDelivery({ ...c.options, adapters: { ...c.options.adapters, slack: adapter } }), wiring = Reflect.get(worker, "wiring") as { work: { run<T>(work: (ports: ChannelPorts) => Promise<T>): Promise<T> } };
    const { run } = wiring.work; let count = 0;
    await new Promise<void>((dead) => {
      wiring.work = { run: (work) => { if (++count < after) return run(work); dead(); return new Promise(() => undefined); } };
      void worker.runOne("slack", c.still).then((found) => { if (!found) dead(); });
    });
  };

  it("loses nothing when a worker dies, wherever that is, and never makes a third copy", async () => {
    await c.link(slack, w.bob); await carded();
    await dies(1); expect(await row()).toMatchObject({ status: "pending", attempts: 0 });
    await dies(2); expect([await row(), c.sees("bob").length]).toMatchObject([{ status: "sending" }, 0]);
    expect(await c.deliver(), "somebody may still be sending it").toBe(0);
    c.pass(MINUTE); await dies(3);
    expect(c.sees("bob").length, "the platform took it, and nobody noted that").toBe(1);
    c.pass(MINUTE); await c.deliver();
    expect([(await row()).status, (await row()).error_code, c.sees("bob").length], "it may be there twice by now, as far as anybody knows").toEqual(["failed", "unclear", 1]);
    // The warning is one line then, and not another card.
    const [{ request_id: request }] = await c.rows(); await c.raise({ kind: "approval.expiring", subjectId: request!, taskId: (await w.request(request!)).taskId }); await c.fan(); await c.deliver();
    expect(c.sees("bob").map(({ text }) => text.split("\n")[0])).toEqual(["Approval needed", "Approval expiring soon: Agent"]);
  });

  it("sends a card twice at most when a worker dies after the call, and corrects both copies once it knows of them", async () => {
    await c.link(slack, w.bob); const request = await carded();
    await dies(3); c.pass(MINUTE); expect(await c.deliver()).toBe(1);
    const [lost, known] = c.sees("bob"); expect([lost!.buttons.length, known!.buttons.length]).toEqual([3, 3]);
    // Pressed on the copy that nobody knew of.
    const { id } = await row(); await c.work(({ channels }) => channels.answered(id, null, lost!.ref, c.clock.now()));
    await w.decide(w.carol, request, "reject"); await c.fan(); await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringMatching(/^Rejected/) }, { buttons: ["open"], text: expect.stringMatching(/^Rejected/) }]);
  });

  it("writes down what it sent although the database is away for a moment", async () => {
    await c.link(slack, w.bob); await carded();
    const worker = createChannelDelivery(c.options), wiring = Reflect.get(worker, "wiring") as { work: { run(work: unknown): Promise<unknown> } }, { run } = wiring.work; let count = 0;
    wiring.work = { run: (work) => { count++; return count === 3 || count === 4 ? Promise.reject(new Error("the connection is gone")) : run(work); } };
    expect(await worker.runOne("slack", c.still)).toBe(true);
    c.pass(HOUR); expect([await c.deliver(), c.sees("bob").length, (await row()).status]).toEqual([0, 1, "sent"]);
  });

  /** What four lanes and the checks do for a while. */
  const live = async (ms: number, step: number, options: Parameters<typeof createChannelDelivery>[0] = c.options) => {
    const worker = createChannelDelivery(options), health = createChannelHealth(options);
    for (let past = 0; past < ms; past += step) { c.pass(step); await health.runOne(c.still); await Promise.all([1, 2, 3, 4].map(() => worker.runOne("slack", c.still))); }
  };
  it("loses no card in an hour without an answer, and leaves two copies of one at most", async () => {
    const people = [w.admin, w.bob, w.carol]; for (const who of people) await c.link(slack, who);
    const before = []; for (let card = 0; card < 4; card++) before.push(await c.asked(`Before ${card}`)); await c.fan();
    // It does what it is asked, and no answer ever comes back.
    c.slack.platform.fail("accepted-then-lost", Infinity);
    await live(30 * MINUTE, 15 * SECOND);
    const during = []; for (let card = 0; card < 4; card++) during.push(await c.asked(`During ${card}`)); await c.fan();
    await w.decide(w.carol, before[0]!, "reject"); await c.fan();
    await live(30 * MINUTE, 15 * SECOND);
    expect(await state()).toMatchObject({ state: "waiting", problem: "no_answer" });
    expect((await c.rows()).filter((found) => found.status === "failed"), "nothing was given up").toEqual([]);
    expect(c.slack.platform.messages().length, "it was asked with checks, and not with people's cards").toBeLessThanOrEqual(4);
    c.slack.platform.fail("accepted-then-lost", 0);
    await live(6 * MINUTE, 5 * SECOND);
    for (const who of people) for (const { title } of [...before.slice(1), ...during]) {
      const copies = c.sees(who.displayName).filter(({ text }) => text.includes(title)).length;
      expect(copies, `${title} for ${who.displayName}`).toBeGreaterThanOrEqual(1); expect(copies, `${title} for ${who.displayName}`).toBeLessThanOrEqual(2);
    }
    expect([new Set((await c.rows()).map(({ status }) => status)), await state()]).toEqual([new Set(["sent", "skipped"]), { state: "on", problem: null, failures: 0 }]);
    expect([(await events("channel.broken")).map(({ detail }) => detail), await audited()], "told once").toEqual([["no_answer"], [["channel.broken", "no_answer"], ["channel.restored", undefined]]]);
  }, 60_000);

  it("tells administrators after eight rounds when every check is fine and no message gets an answer", async () => {
    for (const who of [w.admin, w.bob, w.carol]) await c.link(slack, who);
    for (let card = 0; card < 4; card++) await c.asked(`Silent ${card}`); await c.fan();
    const options = { ...c.options, adapters: { ...c.options.adapters, slack: { ...c.slack.adapter, check: async () => ({ kind: "ok" as const, config: {} }) } } };
    c.slack.platform.fail("not-connected", Infinity);
    await live(4 * MINUTE, 5 * SECOND, options);
    expect([(await state()).problem, (await events("channel.broken")).length]).toEqual([null, 0]);
    await live(20 * MINUTE, 5 * SECOND, options);
    expect([(await state()).problem, (await events("channel.broken")).map(({ detail }) => detail)]).toEqual(["no_answer", ["no_answer"]]);
    c.slack.platform.fail("not-connected", 0); await live(8 * MINUTE, 5 * SECOND, options);
    expect([await state(), (await c.rows()).every(({ status }) => status === "sent")]).toEqual([{ state: "on", problem: null, failures: 0 }, true]);
  }, 60_000);

  it("lets a message that cannot be handled delay nobody else, and gives it up with a word", async () => {
    for (const who of [w.admin, w.bob, w.carol]) await c.link(slack, who);
    await carded("Secret title");
    const poisoned = posting((channel, address, card, signal) => { if (address.conversation === "D-U-bob") throw new TypeError("Cannot read Secret title"); return c.slack.adapter.chat!.post(channel, address, card, signal); });
    for (let turn = 0; turn < 3; turn++) await poisoned.runOne("slack", c.still);
    expect((await c.rows()).map(({ who, status, error_code }) => [who, status, error_code])).toEqual([["admin", "sent", null], ["bob", "pending", "unclear"], ["carol", "sent", null]]);
    expect(await state(), "that says nothing about Slack").toEqual({ state: "on", problem: null, failures: 0 });
    c.pass(MINUTE); await poisoned.runOne("slack", c.still);
    expect(await row()).toMatchObject({ status: "failed", error_code: "internal" });
    const lines = logged.mock.calls.flat().join("\n");
    expect(lines).toMatch(/A message to slack failed in Taskbay itself: TypeError at /); expect(lines, "no text of anybody").not.toContain("Secret");
  });

  it("goes on with the others when one card cannot be read, and ends that one when its time is over", async () => {
    for (const who of [w.bob, w.carol]) await c.link(slack, who);
    await carded();
    const worker = createChannelDelivery(c.options), wiring = Reflect.get(worker, "wiring") as { work: { run<T>(work: (ports: ChannelPorts) => Promise<T>): Promise<T> } }, { run } = wiring.work, bob = (await row()).id;
    wiring.work = { run: (work) => run((ports) => work({ ...ports, cardFacts: async (delivery: DeliveryRecord, now: Date) => { if (delivery.id === bob) throw new RangeError("poisoned"); return ports.cardFacts(delivery, now); } })) };
    const turns = async (count: number) => { for (let turn = 0; turn < count; turn++) await worker.runOne("slack", c.still); };
    await turns(3);
    expect([await row(), await row("carol"), await state()]).toMatchObject([{ status: "pending", error_code: "internal", attempts: 1 }, { status: "sent" }, { state: "on" }]);
    await c.store.sql("update channel_deliveries set give_up_at = ? where id = ?", [new Date(c.clock.now().getTime() + MINUTE), bob]);
    c.pass(50 * SECOND); await turns(1); c.pass(20 * SECOND); await turns(1);
    expect(await row()).toMatchObject({ status: "failed", error_code: "gave_up" });
    // Looking again at cards that are out does not stop at one either.
    await c.store.sql("update channel_deliveries set status = 'sent', messages_json = '[{\"conversation\":\"D-U-bob\",\"message\":\"1\"}]'::jsonb where id = ?", [bob]);
    await c.share("never"); c.pass(6 * MINUTE);
    expect(await worker.lookAgain()).toBe(1);
  });

  it("stops the channel when only a repair helps, keeps every message and tells the administrators once", async () => {
    for (const who of [w.bob, w.carol]) await c.link(slack, who);
    await carded(); c.slack.platform.fail("login-refused", 3);
    await c.deliver();
    expect(await state()).toMatchObject({ state: "broken", problem: "login_refused" });
    expect((await c.rows()).map(({ status, attempts, error_code }) => [status, attempts, error_code]).sort(), "one was tried, and the other one waits for the repair").toEqual([["pending", 0, "login_refused"], ["pending", 0, null]].sort());
    expect(await c.health.runOne(c.still), "in five minutes").toBe(false);
    for (let check = 0; check < 2; check++) { c.pass(5 * MINUTE + SECOND); expect(await c.health.runOne(c.still)).toBe(true); expect((await state()).state).toBe("broken"); }
    c.pass(5 * MINUTE + SECOND); await c.health.runOne(c.still);
    expect(await state(), "until a message arrived").toMatchObject({ state: "on", problem: "login_refused" });
    expect(await c.deliver()).toBe(2);
    expect([await state(), (await events("channel.broken")).length, await audited()]).toEqual([{ state: "on", problem: null, failures: 0 }, 1, [["channel.broken", "login_refused"], ["channel.restored", undefined]]]);
  });

  it("makes no call without the secret, or for a channel that the operator does not allow any more", async () => {
    await c.link(slack, w.bob); await carded();
    vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "cd".repeat(32) }));
    await c.deliver();
    expect([(await state()).problem, c.slack.platform.calls()]).toEqual(["secret_unreadable", 0]);
    channelEnvironment(); await c.store.sql("update channels set state = 'on', problem = null");
    await createChannelDelivery({ ...c.options, allowed: { ...c.options.allowed, slack: false } }).runOne("slack", c.still);
    expect([(await state()).problem, c.slack.platform.calls(), (await row()).status]).toEqual(["not_allowed", 0, "pending"]);
  });

  it("waits as long as the platform asks, with the message as it was", async () => {
    await c.link(slack, w.bob); await carded(); c.slack.platform.fail("wait");
    await c.delivery.runOne("slack", c.still);
    expect([await state(), await row()]).toMatchObject([{ state: "on", failures: 0 }, { status: "pending", attempts: 0 }]);
    c.pass(6 * SECOND); expect(await c.delivery.runOne("slack", c.still)).toBe(false);
    c.pass(2 * SECOND); expect(await c.delivery.runOne("slack", c.still)).toBe(true);
    expect((await row()).status).toBe("sent");
  });

  it("tells a person once that they cannot be reached there, and tries with the next message", async () => {
    const account = await c.link(slack, w.bob); c.slack.platform.fail("person-gone", 2);
    const problem = async () => (await c.work(({ channels }) => channels.findAccount(w.org, account)))!.problem;
    await carded("One"); await c.deliver(); await carded("Two"); await c.deliver();
    expect([(await c.rows()).map(({ status, error_code }) => [status, error_code]), await problem(), (await events("channel.unreachable"))]).toEqual([[["failed", "person_gone"], ["failed", "person_gone"]], "person_gone", [{ to: w.bob.membershipId, detail: "person_gone" }]]);
    await c.fan(); expect((await c.inbox("channel.unreachable")).map(({ who }) => who)).toEqual(["bob"]);
    await carded("Three"); await c.deliver();
    expect([await problem(), (await row()).status]).toEqual([null, "sent"]);
  });

  it("finds the conversation again when it is gone, gives up the third time, and writes to nobody else", async () => {
    const account = await c.link(slack, w.bob), address = async () => (await c.work(({ channels }) => channels.findAccount(w.org, account)))!.address;
    await carded("One"); c.slack.platform.fail("conversation-gone"); await c.delivery.runOne("slack", c.still);
    expect([await address(), (await row()).status]).toEqual([null, "pending"]);
    await c.deliver();
    expect([await address(), c.sees("bob").length]).toEqual([{ conversation: "D-U-bob" }, 1]);

    await carded("Two"); const gone = posting(async () => ({ kind: "moved" })); for (let turn = 0; turn < 3; turn++) { c.pass(2 * SECOND); await gone.runOne("slack", c.still); }
    expect(await row()).toMatchObject({ status: "failed", error_code: "person_gone" });
    // The platform says that the ID belongs to another account.
    await carded("Three"); await delivery({ locate: async () => ({ kind: "located", externalId: "U-carol", address: { conversation: "D-U-carol" }, label: "Carol" }) }).runOne("slack", c.still);
    expect([await row(), c.sees("carol"), await address()]).toMatchObject([{ status: "failed", error_code: "person_gone" }, [], null]);
  });

  it("does not take a refusal of one thing for a fault of the channel, and stops when different things are refused to three people in a row", async () => {
    const people = [w.admin, w.bob, w.carol]; for (const who of people) await c.link(slack, who);
    await carded("Refused to everybody"); c.slack.platform.fail("message-refused", 3); await c.deliver();
    expect([(await c.rows()).map(({ status, error_code }) => [status, error_code]), (await state()).state]).toEqual([people.map(() => ["failed", "message_refused"]), "on"]);
    await carded("Fine"); await c.deliver(); expect((await c.rows()).slice(3).map(({ status }) => status)).toEqual(["sent", "sent", "sent"]);
    // From now on nothing is taken, and no check shows it.
    c.slack.platform.fail("message-refused", 99); await carded("First"); await carded("Second"); await carded("Third");
    await c.store.sql("update channel_deliveries d set priority = case when r.title = 'First' and a.external_id <> 'U-carol' then 0 when r.title = 'Second' and a.external_id = 'U-carol' then 1 else 2 end from decision_requests r, channel_accounts a where r.id = d.request_id and a.id = d.account_id and d.status = 'pending'");
    await c.deliver();
    expect([await state(), (await c.rows()).slice(6).map(({ status }) => status).sort()], "the others wait").toEqual([{ state: "broken", problem: "messages_refused", failures: 0 }, ["failed", "failed", "failed", ...Array.from({ length: 6 }, () => "pending")]]);
    await c.health.runOne(c.still); c.pass(HOUR + SECOND); c.slack.platform.fail("message-refused", 0); await c.health.runOne(c.still); expect((await state()).state).toBe("on");
    // It is still so: the next refusal stops it again, and nobody is told again.
    c.slack.platform.fail("message-refused", 99); await c.deliver(); expect((await state()).state).toBe("broken");
    expect((await events("channel.broken")).length).toBe(1);
    c.slack.platform.fail("message-refused", 0); c.pass(HOUR + SECOND); await c.health.runOne(c.still); await c.deliver();
    expect([await state(), (await c.rows()).filter(({ status }) => status === "pending")]).toEqual([{ state: "on", problem: null, failures: 0 }, []]);
  });

  it("drops a card that is not needed any more before it was sent, and one whose time is over with a word", async () => {
    const bob = await c.link(slack, w.bob), skipped = async (title: string, change: (request: Awaited<ReturnType<typeof carded>>) => Promise<unknown>) => { const request = await carded(title); await change(request); await c.deliver(); const found = await row(); expect(found.messages_json, title).toEqual([]); return [found.status, found.error_code]; };
    const grants = (enabled: boolean) => c.store.sql("update access_grants set enabled = ? where subject_id = ?", [enabled, w.bob.membershipId]), choose = (notify: string) => c.store.sql("update channel_accounts set notify = ? where id = ?", [notify, bob]);
    expect(await skipped("decided", (request) => w.decide(w.carol, request, "reject"))).toEqual(["skipped", null]);
    expect(await skipped("revised", (request) => w.service().revise({ principal: w.alice, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Another" } }))).toEqual(["skipped", null]);
    expect(await skipped("sent back", async (request) => { await w.decide(w.carol, request, "request_changes"); })).toEqual(["skipped", null]);
    expect(await skipped("not wanted", () => choose("off"))).toEqual(["skipped", null]); await choose("needs_me");
    expect(await skipped("no access", () => grants(false))).toEqual(["skipped", null]); await grants(true);
    expect(await skipped("person off", () => w.enabled(w.bob, false))).toEqual(["skipped", null]); await w.enabled(w.bob, true);
    expect(await skipped("ran out", (request) => w.runOut(request.id))).toEqual(["failed", "gave_up"]);
    expect(await skipped("unlinked", () => c.work(({ channels }) => channels.endLinks([bob], new Date())))).toEqual(["skipped", null]);
  });

  it("drops a notice whose task no longer waits, and one that nobody could send for a day with a word", async () => {
    await c.link(slack, w.bob); await c.share("never");
    const waits = async (id: string) => { await w.observe(working(id)); await w.observe({ task: { id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "Which?" }] } } } }); await c.fan(); };
    await waits("gone"); await w.observe({ task: { id: "gone", contextId: "ctx-gone", status: { state: "TASK_STATE_COMPLETED" } } }); await c.deliver();
    expect(await row()).toMatchObject({ kind: "notice", status: "skipped" });
    await waits("late"); c.pass(25 * HOUR); await c.store.sql("update memberships set signed_in_at = now()"); await c.deliver();
    expect(await row()).toMatchObject({ kind: "notice", status: "failed", error_code: "gave_up" });
  });

  it("corrects a card although the event of the decision was lost", async () => {
    await c.link(slack, w.bob); const request = await carded(); await c.deliver();
    await w.decide(w.carol, request, "reject"); await c.store.sql("delete from outbox_messages where topic = 'notification.event' and status = 'pending'");
    c.pass(MINUTE); expect(await c.delivery.lookAgain()).toBe(1); await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringMatching(/^Rejected/) }]);
    c.pass(2 * MINUTE); expect(await c.delivery.lookAgain(), "it shows what is true").toBe(0);
  });

  it("takes text and buttons back within six minutes after a grant was taken or the switch turned off, and does nothing when nothing changed", async () => {
    await c.link(slack, w.bob); await c.link(slack, w.carol); await carded("Refund order 77"); await c.deliver();
    const calls = c.slack.platform.calls(), minutes = async (count: number) => { let differed = 0; for (let minute = 0; minute < count; minute++) { c.pass(MINUTE); differed += await c.delivery.lookAgain(); await c.deliver(); } return differed; };
    expect([await minutes(6), c.slack.platform.calls() - calls]).toEqual([0, 0]);
    await c.store.sql("update access_grants set enabled = false where subject_id = ?", [w.bob.membershipId]);
    expect(await minutes(6)).toBe(1);
    expect([c.sees("bob")[0], c.sees("carol")[0]!.buttons.length]).toMatchObject([{ buttons: ["open"], text: expect.not.stringMatching(/Refund|Agent\n/) }, 3]);
    await c.store.sql("update access_grants set enabled = true where subject_id = ?", [w.bob.membershipId]);
    await c.share("never"); await minutes(6);
    expect(c.sees("carol")).toMatchObject([{ buttons: ["open"], text: expect.not.stringContaining("Refund") }]);
  });

  it("does not change every card because a channel was checked or broken for a while", async () => {
    await c.link(slack, w.bob); await carded(); await c.deliver();
    for (const state of ["checking", "broken"]) { await c.store.sql("update channels set state = ?", [state]); c.pass(6 * MINUTE); expect(await c.delivery.lookAgain(), state).toBe(0); }
    await c.store.sql("update channels set state = 'closing'"); c.pass(6 * MINUTE); expect(await c.delivery.lookAgain(), "turned off: nobody can press any more").toBe(1);
  });

  it("changes every copy it knows, goes on when one of them is gone, and leaves alone what cannot be changed", async () => {
    await c.link(slack, w.bob); const request = await carded(); await c.deliver();
    const gone: MessageRef = { conversation: "D-U-bob", message: "gone" };
    await c.store.sql("update channel_deliveries set messages_json = jsonb_build_array(?::jsonb) || messages_json", [JSON.stringify(gone)]);
    await w.decide(w.carol, request, "reject"); await c.fan(); await c.deliver();
    expect([await row(), c.sees("bob")[0]!.buttons]).toMatchObject([{ status: "sent", error_code: null }, ["open"]]);
    await c.store.sql("update channel_deliveries set messages_json = jsonb_build_array(?::jsonb)", [JSON.stringify(gone)]);
    await c.work(({ channels }) => channels.refreshRequest(w.org, request.id, c.clock.now())); expect(await c.deliver()).toBe(1);
    expect(await row()).toMatchObject({ status: "sent", error_code: "message_gone" });
  });

  it("keeps trying to change a card while the platform does not answer, and ends after a week", async () => {
    await c.link(slack, w.bob); const request = await carded(); await c.deliver();
    await w.decide(w.carol, request, "reject"); await c.fan(); c.slack.platform.fail("server-error");
    await c.delivery.runOne("slack", c.still);
    expect([await state(), await row()]).toMatchObject([{ state: "waiting", failures: 1 }, { status: "pending", error_code: "no_answer" }]);
    await c.store.sql("update channels set state = 'on'"); c.pass(7 * 24 * HOUR); c.slack.platform.fail("server-error");
    await c.delivery.runOne("slack", c.still);
    expect(await row(), "it was tried once more").toMatchObject({ status: "failed", error_code: "gave_up" });
  });

  it("asks nothing more of a mailbox after an address was refused, until a test arrives", async () => {
    const email = await c.open("email"), account = await c.link(email, w.bob);
    await carded("One"); await carded("Two"); c.pass(MINUTE); c.email.platform.fail("person-gone");
    // One mail holds twenty. This is one that did not fit into it.
    await c.store.sql("update channel_deliveries set available_at = ? where id = ?", [new Date(c.clock.now().getTime() + 2 * MINUTE), (await c.rows("email"))[1]!.id]);
    await c.delivery.runOne("email", c.still); const calls = c.email.platform.calls(); c.pass(2 * MINUTE); await c.deliver("email");
    expect([(await c.rows("email")).map(({ status, error_code }) => [status, error_code]), c.email.platform.calls() - calls]).toEqual([[["failed", "address_refused"], ["failed", "address_refused"]], 0]);
    await carded("Three"); expect((await c.rows("email")).length, "not even planned").toBe(2);
    await c.raise({ kind: "test", toMembershipId: w.bob.membershipId, detail: account }); await c.fan(); await c.deliver("email");
    await carded("Four"); expect((await c.rows("email")).length).toBe(4);
  });

  it("sends nothing new while a channel is turned off, and still takes the buttons back", async () => {
    await c.link(slack, w.bob); await carded("Out"); await c.deliver(); await carded("New");
    await c.work(async ({ channels }) => { const now = (await channels.lockChannel(w.org, "slack"))!; await channels.save({ ...now, state: "closing", checkAt: c.clock.now(), updatedAt: c.clock.now() }); await channels.withdraw(slack.id, c.clock.now()); });
    await c.deliver();
    expect(c.sees("bob")).toMatchObject([{ buttons: ["open"], text: expect.stringContaining("Out") }]);
    await c.health.runOne(c.still);
    expect([(await state()).state, (await row()).status]).toEqual(["off", "skipped"]);
  });

  it("leaves the platform in peace when this process stops in the middle of a call", async () => {
    await c.link(slack, w.bob); await carded(); c.slack.platform.fail("silent");
    const stop = new AbortController(), running = c.delivery.runOne("slack", stop.signal);
    await vi.waitFor(() => expect(c.slack.platform.calls()).toBe(1)); stop.abort(); await running;
    expect([await state(), await row()]).toMatchObject([{ state: "on", failures: 0 }, { status: "pending", error_code: "unclear" }]);
  });

  it("hands a link code over to the one who sends it, and settles what came of it", async () => {
    const asked = vi.mocked(sendCode), account = c.store.newAccount(slack.id, w.bob.membershipId, { pending: { typed: "bob" } });
    await c.store.run((channels) => channels.saveAccount(account));
    const code = async (answer: Awaited<ReturnType<typeof sendCode>>) => { asked.mockResolvedValueOnce(answer); await c.store.run((channels) => channels.plan([{ ...c.store.card({ channelId: slack.id, accountId: account.id }, randomUUID()), kind: "code", requestId: null, revision: null, availableAt: c.clock.now(), giveUpAt: new Date(c.clock.now().getTime() + 15 * MINUTE) }], c.clock.now())); c.pass(2 * SECOND); await c.delivery.runOne("slack", c.still); return row(); };
    const ref = { conversation: "D-U-bob", message: "1" }, problem = async () => (await c.work(({ channels }) => channels.findAccount(w.org, account.id)))!.problem;
    expect(await code({ kind: "sent", message: ref })).toMatchObject({ kind: "code", status: "sent", messages_json: [ref] });
    expect([asked.mock.lastCall![3].accountId, asked.mock.lastCall![2].id]).toEqual([account.id, slack.id]);
    expect([await code({ kind: "unreachable", code: "too_many_codes" }), await problem(), await events("channel.unreachable")]).toMatchObject([{ status: "failed", error_code: "too_many_codes" }, "too_many_codes", []]);
    await c.store.sql("update channel_accounts set state = 'ended'"); const calls = asked.mock.calls.length;
    expect([await code({ kind: "sent", message: ref }), asked.mock.calls.length]).toMatchObject([{ status: "skipped" }, calls]);
  });

  it("stores what a platform says about a message even if the database could not hold it", async () => {
    await c.link(slack, w.bob); await carded();
    await posting(async () => ({ kind: "sent", message: { conversation: "D-U-bob", message: "1\u0000\uD800" } })).runOne("slack", c.still);
    expect(await row()).toMatchObject({ status: "sent" });
  });

  it("shows in the metrics what works and how long messages wait, by kind and without a name", async () => {
    for (const who of [w.bob, w.carol]) await c.link(slack, who); await carded(); await c.delivery.runOne("slack", c.still);
    const metrics = async (kinds = ["slack", "email"]) => Object.fromEntries((await channelDatabaseFamilies(ormQuery(w.orm), kinds, Date.now() + MINUTE)).map(({ name, samples }) => [name, samples]));
    const found = await metrics(), waited = (kind: string) => found.taskbay_channel_oldest_waiting_seconds!.find(({ labels }) => labels?.kind === kind)!.value;
    expect(found.taskbay_channel_up, "nobody set up mail").toEqual([{ labels: { kind: "slack" }, value: 1 }]);
    expect(found.taskbay_channel_deliveries!.filter(({ value }) => value)).toEqual([{ labels: { kind: "slack", status: "pending" }, value: 1 }, { labels: { kind: "slack", status: "sent" }, value: 1 }]);
    expect(found.taskbay_channel_deliveries!.length, "a series never disappears").toBe(10);
    expect([waited("email"), Math.round(waited("slack") / 10)]).toEqual([0, 6]);
    for (const [state, up] of [["waiting", [0]], ["broken", [0]], ["closing", [1]], ["off", []]] as const) { await c.store.sql("update channels set state = ?", [state]); expect((await metrics()).taskbay_channel_up!.map(({ value }) => value), state).toEqual(up); }
    expect(await metrics([])).toEqual({});
  });

  it("deletes messages after 90 days, whatever became of them", async () => {
    await c.link(slack, w.bob); for (const title of ["a", "b", "c"]) await carded(title);
    await c.store.sql("update channel_deliveries set status = 'sent', updated_at = now() - interval '91 days' where id <> ?", [(await row()).id]);
    expect([await deleteOldMessages({ orm: w.orm }), (await c.rows()).length]).toEqual([2, 1]);
  });
});
