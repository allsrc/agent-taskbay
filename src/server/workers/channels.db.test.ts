import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { onEachDatabase, type ApprovalWorld } from "../adapters/db/approvals.test.support";
import { WebhookChannel } from "../adapters/notify/webhook-channel";
import type { ChannelRecord } from "../domain/channel-model";
import { ALLOWED, channelEnvironment, channelWorld, type ChannelWorld } from "../runtime/channels/channels.test.support";
import { ChannelList } from "../runtime/channels/list";
import { createNotificationDelivery, createNotificationFanout } from "../runtime/notification-delivery";
import { loopHeartbeats, retryTotals } from "../runtime/worker-report";
import { startChannelLoops } from "./channel-loops";
import { startDeliveryLoop } from "./delivery-loop";
import { startNotificationLoop } from "./notification-loop";

/** The loops as a worker runs them, on a real clock. */
onEachDatabase("the loops of the channels", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord, stops: Array<() => Promise<void>> = [];
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { channelEnvironment(); vi.restoreAllMocks(); vi.spyOn(console, "warn").mockImplementation(() => undefined); vi.spyOn(console, "error").mockImplementation(() => undefined); await w.tidy(); c = await channelWorld(w); });
  afterEach(async () => { await Promise.all(stops.map((stop) => stop())); stops = []; });

  const list = () => new ChannelList(() => c.store.run((channels) => channels.all()));
  const start = (more: Parameters<typeof startChannelLoops>[0] = {}) => { const stop = startChannelLoops({ orm: w.orm, allowed: ALLOWED, adapters: c.options.adapters, channels: list(), inbox: { runOne: async () => false }, ...more }); stops.push(stop); return stop; };
  const running = () => loopHeartbeats().map(({ label }) => label).filter((label) => label.startsWith("channel"));
  const soon = (check: () => unknown) => vi.waitFor(check, { timeout: 8000, interval: 50 });

  it("starts nothing for an installation that has no such channel, and one set of lanes for each kind it has", async () => {
    start({ adapters: { slack: undefined, teams: undefined, email: undefined } }); expect(running()).toEqual([]);
    const stop = start({ adapters: { ...c.options.adapters, slack: undefined } }); expect(running(), "nobody presses anything in a mail").toEqual(["channel-checks", "channel-email"]); await stop();
    const both = start(); expect(running()).toEqual(["channel-cards", "channel-checks", "channel-email", "channel-presses", "channel-slack"]);
    await both(); expect(running()).toEqual([]);
  });

  it("asks the database for nothing but the list of channels while nobody has set one up", async () => {
    await c.open("slack", { state: "off", stateSince: new Date(0) });
    await c.store.sql("update channels set state_since = now() - interval '1 day'");
    const asked = vi.fn(async () => false); start({ inbox: { runOne: asked } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const logged = vi.spyOn(w.orm.em.getConnection() as unknown as { logQuery(query: string): void }, "logQuery");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect([logged.mock.calls.length, asked.mock.calls.length]).toEqual([0, 0]);
    logged.mockRestore();
  }, 20_000);

  it("checks a new channel, sends, corrects and stops, all by itself", async () => {
    slack = await c.open("slack", { state: "checking", checkAt: new Date() }); await c.link(slack, w.bob);
    stops.push(startNotificationLoop(createNotificationFanout({ orm: w.orm, allowed: ALLOWED }))); start();
    const request = await c.asked();
    await soon(() => expect(c.sees("bob")).toMatchObject([{ buttons: ["approve", "reject", "open"] }]));
    await w.decide(w.carol, request, "reject");
    await soon(() => expect(c.sees("bob")).toMatchObject([{ buttons: ["open"] }]));
    await c.store.sql("update channels set state = 'closing', check_at = now()");
    await soon(async () => expect((await c.channelNow(slack.id)).state).toBe("off"));
  }, 40_000);

  it("goes on with the next press when one could not be acted on, and counts that", async () => {
    await c.open("slack"); const presses = [() => { throw new Error("no database"); }, () => true, () => { throw new Error("no database"); }, () => true]; let acted = 0;
    const retries = () => new Map(retryTotals()).get("Presses in chats") ?? 0, before = retries();
    start({ inbox: { runOne: async () => { const press = presses.shift(); if (!press) return false; const found = press(); acted++; return found; } } });
    await soon(() => expect([presses.length, acted, retries() - before]).toEqual([0, 2, 2]));
  });

  it("keeps a Slack that never answers away from mail, the webhook, the inbox and the presses", async () => {
    const received: string[] = [], receiver = createServer((request, response) => { received.push(String(request.headers["x-agent-taskbay-delivery"])); request.resume(); response.end("ok"); });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    try {
      slack = await c.open("slack"); const email = await c.open("email");
      for (const who of [w.admin, w.bob, w.carol]) await c.link(slack, who);
      await c.link(email, w.bob); c.slack.platform.fail("silent", Infinity);
      const channel = new WebhookChannel({ url: `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook`, secret: "s".repeat(40), organizationSlug: "local" }), pressed = vi.fn(async () => false);
      stops.push(startNotificationLoop(createNotificationFanout({ orm: w.orm, channel, allowed: ALLOWED })), startDeliveryLoop(createNotificationDelivery({ orm: w.orm, channel })));
      const stop = start({ inbox: { runOne: pressed } });
      for (let count = 0; count < 3; count++) await c.asked(`Card ${count}`);
      await soon(async () => expect((await c.rows()).filter(({ status }) => status === "sending").length, "every lane for Slack is taken").toBe(3));
      await c.raise({ kind: "test", toMembershipId: w.bob.membershipId }); pressed.mockClear(); const before = received.length;
      await soon(() => expect([c.mails("bob").length, received.length > before, pressed.mock.calls.length > 2]).toEqual([1, true, true]));
      expect((await c.inbox("test")).map(({ who }) => who)).toEqual(["bob"]);
      expect((await c.rows()).filter(({ status }) => status === "sending").length, "they still wait for an answer").toBe(3);

      // The process stops: the calls may end by themselves for 20 seconds, then they are cut off, and nothing counts against Slack.
      stops = stops.filter((other) => other !== stop); const began = Date.now(); await stop();
      expect(Date.now() - began).toBeGreaterThan(18_000); expect(Date.now() - began).toBeLessThan(25_000);
      expect([(await c.rows()).filter(({ error_code }) => error_code === "unclear").length, await c.channelNow(slack.id)]).toMatchObject([3, { state: "on", failures: 0 }]);
    } finally { receiver.closeAllConnections(); await new Promise<void>((resolve) => receiver.close(() => resolve())); }
  }, 60_000);

  it("goes on with a check of one channel while another platform hangs", async () => {
    slack = await c.open("slack", { state: "checking", checkAt: new Date() }); const email = await c.open("email", { state: "checking", checkAt: new Date() });
    c.slack.platform.fail("silent", Infinity); start();
    await soon(async () => expect((await c.channelNow(email.id)).state).toBe("on"));
    expect((await c.channelNow(slack.id)).state).toBe("checking");
    c.slack.platform.fail("silent", 0);
  }, 60_000);
});
