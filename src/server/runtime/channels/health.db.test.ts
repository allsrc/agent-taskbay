import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { onEachDatabase, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import type { ChannelAdapter } from "../../application/ports/channels";
import type { ChannelRecord } from "../../domain/channel-model";
import { HOUR, MINUTE, SECOND, channelEnvironment, channelWorld, type ChannelWorld } from "./channels.test.support";
import { createChannelHealth } from "./health";

/** How a channel is turned on, off and on again by itself. */
onEachDatabase("checking a channel", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord;
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { channelEnvironment(); vi.restoreAllMocks(); vi.spyOn(console, "error").mockImplementation(() => undefined); vi.spyOn(console, "warn").mockImplementation(() => undefined); c = await channelWorld(w); });

  const setUp = async (state: ChannelRecord["state"], over: Partial<ChannelRecord> = {}) => { slack = await c.open("slack", { state, checkAt: new Date(), ...over }); };
  /** One check, if one is due: the state, the problem, the failures, and in how many seconds the next one is. */
  const check = async (health = c.health) => {
    const due = await health.runOne(c.still), now = await c.channelNow(slack.id);
    return due ? [now.state, now.problem, now.failures, now.checkAt && Math.round((now.checkAt.getTime() - c.clock.now().getTime()) / 1000)] : "not due";
  };
  const told = async () => (await c.store.sql<{ detail: string }>("select payload_json->>'detail' as detail from outbox_messages where topic = 'notification.event' and payload_json->>'subjectId' = ? order by created_at", [slack.id])).map(({ detail }) => detail);
  const adapter = (change: Partial<ChannelAdapter>) => createChannelHealth({ ...c.options, adapters: { ...c.options.adapters, slack: { ...c.slack.adapter, ...change } } });

  it("turns a channel on after its settings were saved, and keeps what it found", async () => {
    await setUp("checking", { config: { receive: "address" }, problem: null });
    expect(await check()).toEqual(["on", null, 0, 900]);
    expect(await c.channelNow(slack.id)).toMatchObject({ version: 1, config: { receive: "address", teamId: "W-FAKE", teamName: "Acme" }, checkedAt: expect.any(Date) });
    expect(await check()).toBe("not due");
    c.pass(15 * MINUTE + SECOND); expect(await check()).toEqual(["on", null, 0, 900]);
  });

  it("asks again in a minute when a new channel gets no answer, and says so only where somebody waits for messages", async () => {
    await setUp("checking"); c.slack.platform.fail("not-connected", Infinity);
    for (let failures = 1; failures <= 9; failures++) { expect(await check()).toEqual(["checking", failures < 8 ? null : "no_answer", failures, 60]); c.pass(61 * SECOND); }
    expect(await told()).toEqual([]);
    await c.link(slack, w.bob); await c.store.sql("update channels set failures = 7, problem = null");
    await check(); expect(await told()).toEqual(["no_answer"]);
  });

  it("tells administrators about a login that is refused, once, and not while somebody sets the channel up", async () => {
    await setUp("checking"); c.slack.platform.fail("login-refused", Infinity);
    expect([await check(), await told()]).toEqual([["broken", "login_refused", 0, 300], []]);
    c.pass(5 * MINUTE + SECOND); expect([await check(), await told()]).toEqual([["broken", "login_refused", 0, 300], []]);

    await c.store.sql("delete from channels"); await setUp("on"); await c.link(slack, w.bob);
    expect([await check(), await told()]).toEqual([["broken", "login_refused", 0, 300], ["login_refused"]]);
    c.slack.platform.fail("login-refused", 0); c.pass(5 * MINUTE + SECOND);
    expect(await check(), "the problem stays until a message arrived").toEqual(["on", "login_refused", 0, 900]);
    c.slack.platform.fail("login-refused", 1); c.pass(15 * MINUTE + SECOND);
    expect([await check(), await told()]).toEqual([["broken", "login_refused", 0, 300], ["login_refused"]]);
  });

  it("lets one check without an answer stop nothing that works, and backs off while nothing does", async () => {
    await setUp("on"); c.slack.platform.fail("server-error", Infinity);
    expect(await check()).toEqual(["on", null, 0, 60]);
    await c.store.sql("update channels set state = 'waiting', failures = 1, check_at = now() - interval '1 second'");
    const seen = []; for (let round = 0; round < 8; round++) { const found = await check() as unknown[]; seen.push(found[3]); c.pass((found[3] as number + 1) * SECOND); }
    expect(seen).toEqual([10, 20, 40, 80, 160, 300, 300, 300]);
    expect([await c.channelNow(slack.id), await told()]).toMatchObject([{ state: "waiting", problem: "no_answer", failures: 9 }, ["no_answer"]]);
    c.slack.platform.fail("server-error", 0); expect(await check(), "the next round waits longer, until a message arrived").toEqual(["on", "no_answer", 9, 900]);
  });

  it("does as the platform asks, and looks after a broken channel every five minutes", async () => {
    await setUp("on"); c.slack.platform.fail("wait"); expect(await check()).toEqual(["on", null, 0, 60]);
    c.pass(MINUTE + SECOND); expect(await check(adapter({ check: async () => ({ kind: "later", afterMs: 9 * HOUR }) }))).toEqual(["on", null, 0, 3600]);
    await c.store.sql("update channels set state = 'broken', problem = 'login_refused', check_at = now() - interval '1 second'"); c.slack.platform.fail("not-connected");
    expect(await check()).toEqual(["broken", "login_refused", 0, 300]);
  });

  it("survives a fault of its own, and never repeats what the error says", async () => {
    await setUp("on"); const failing = adapter({ check: async () => { throw new TypeError("xoxb-secret"); } });
    expect(await check(failing)).toEqual(["on", null, 0, 60]);
    expect(vi.mocked(console.error).mock.calls.flat().join()).toMatch(/A check of slack failed in Taskbay itself: TypeError at (?!.*xoxb)/);
  });

  it("learns nothing from a check that it cut off itself, because the process stops", async () => {
    await setUp("waiting", { failures: 3 }); c.slack.platform.fail("silent");
    const stop = new AbortController(), running = c.health.runOne(stop.signal);
    await vi.waitFor(() => expect(c.slack.platform.calls()).toBe(1)); stop.abort(); expect(await running).toBe(true);
    expect(await c.channelNow(slack.id)).toMatchObject({ state: "waiting", failures: 3 });
    expect(await check(), "its lease is not over").toBe("not due"); c.pass(MINUTE + SECOND); expect(await check()).toEqual(["on", null, 3, 900]);
  });

  it("changes nothing with a late answer about older settings, or when a message knew more", async () => {
    await setUp("checking"); const during = (work: () => Promise<unknown>) => adapter({ check: async () => { await work(); return { kind: "broken", code: "login_refused", checkShows: true }; } });
    await during(() => c.store.run(async (channels) => channels.save((await channels.lockChannel(w.org, "slack"))!))).runOne(c.still);
    expect(await c.channelNow(slack.id)).toMatchObject({ state: "checking", problem: null, version: 2 });
    await c.store.sql("update channels set check_at = now() - interval '1 second'");
    await during(() => c.store.sql("update channels set state = 'waiting'")).runOne(c.still);
    expect(await c.channelNow(slack.id)).toMatchObject({ state: "waiting", problem: null });
  });

  it("makes no check with a secret that cannot be opened", async () => {
    await setUp("on"); vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "cd".repeat(32) }));
    expect([await check(), c.slack.platform.calls()]).toEqual([["broken", "secret_unreadable", 0, 300], 0]);
  });

  it("ends turning off when the cards are done, and after ten minutes in any case", async () => {
    await setUp("closing"); expect(await check()).toEqual(["off", null, 0, null]);
    await c.store.sql("delete from channels"); await setUp("on"); await c.link(slack, w.bob); await c.asked(); await c.fan(); await c.deliver();
    await c.work(async ({ channels }) => { const now = (await channels.lockChannel(w.org, "slack"))!; await channels.save({ ...now, state: "closing", checkAt: c.clock.now(), updatedAt: c.clock.now() }); await channels.withdraw(slack.id, c.clock.now()); });
    expect(await check()).toEqual(["closing", null, 0, 2]);
    c.pass(9 * MINUTE); expect(await check()).toEqual(["closing", null, 0, 2]);
    c.pass(2 * MINUTE); expect(await check(), "the platform never answered").toEqual(["off", null, 0, null]);
    expect((await c.rows())[0]!.status, "corrected when the channel is on again").toBe("pending");
  });

  it("leaves a channel alone that is off, or of a kind that this process does not serve", async () => {
    await setUp("off"); expect(await check()).toBe("not due");
    await c.store.sql("update channels set state = 'on'");
    expect(await check(createChannelHealth({ ...c.options, adapters: { slack: undefined, teams: undefined, email: undefined } }))).toBe("not due");
  });
});
