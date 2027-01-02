import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { onEachDatabase, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { DatabaseChannelRepository } from "../../adapters/db/channel-repository";
import type { ChannelAdapter } from "../../application/ports/channels";
import type { ChannelRecord } from "../../domain/channel-model";
import { HOUR, channelEnvironment, channelWorld, type ChannelWorld } from "./channels.test.support";
import { createChannelDelivery } from "./delivery";

/** Several workers, and people who change things, at the same moment. Only PostgreSQL runs transactions side by side. */
onEachDatabase("workers and people at the same moment", (open, postgres) => {
  let w: ApprovalWorld, close: () => Promise<void>, c: ChannelWorld, slack: ChannelRecord;
  beforeAll(async () => { channelEnvironment(); ({ world: w, close } = await open()); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { channelEnvironment(); vi.restoreAllMocks(); await w.tidy(); c = await channelWorld(w); slack = await c.open("slack"); });
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it.runIf(postgres)("sends 500 cards with four workers, each once, and one person gets one at a time", async () => {
    const people = [w.bob]; for (let count = 1; count < 25; count++) people.push(await w.operator(`reader-${randomUUID()}`));
    await c.store.sql("update memberships set signed_in_at = now()");
    const links: string[] = []; for (const who of people) links.push(await c.store.linked(slack.id, who.membershipId, `U-${who.membershipId}`));
    const requests: Array<Awaited<ReturnType<ChannelWorld["asked"]>>> = []; for (let count = 0; count < 20; count++) requests.push(await c.asked(`Card ${count}`));
    await c.store.run((channels) => channels.plan(requests.flatMap((request) => links.map((accountId) => c.store.card({ channelId: slack.id, accountId }, request.id, { giveUpAt: request.expiresAt }))), new Date()));
    // A person gets a new message each second at most, so the clock of this test runs 40 times as fast.
    const start = Date.now(), clock = { now: () => new Date(start + (Date.now() - start) * 40) };
    const posts = new Map<string, number>(), writing = new Set<string>(); let together = 0, twice = 0;
    const chat: NonNullable<ChannelAdapter["chat"]> = { ...c.slack.adapter.chat!, post: async (channel, { conversation }, card) => {
      if (writing.has(conversation)) twice++;
      writing.add(conversation); together = Math.max(together, writing.size); posts.set(card.clickKey, (posts.get(card.clickKey) ?? 0) + 1);
      await pause(5); writing.delete(conversation);
      return { kind: "sent", message: { conversation, message: card.clickKey } };
    } };
    const left = async () => (await c.store.sql("select 1 from channel_deliveries where status <> 'sent'")).length, until = Date.now() + 50_000;
    const lanes = Array.from({ length: 4 }, () => createChannelDelivery({ ...c.options, clock, adapters: { ...c.options.adapters, slack: { ...c.slack.adapter, chat } } })).flatMap((worker) => [1, 2, 3, 4].map(async () => {
      for (let idle = 0; Date.now() < until;) if (await worker.runOne("slack", c.still)) idle = 0; else if (++idle > 20 && !await left()) return; else await pause(10);
    }));
    await Promise.all(lanes);
    expect([await left(), posts.size, Math.max(...posts.values()), twice]).toEqual([0, 500, 1, 0]);
    expect(together, "they did work side by side").toBeGreaterThan(1);
    for (const person of people.slice(1)) await w.enabled(person, false);
  }, 90_000);

  /** Runs both at the same moment, 50 times. Nobody waits for ever, and no event has to be handled twice because of it. */
  const rounds = async (prepare: (round: number) => Promise<Array<() => Promise<unknown>>>) => {
    const failed: unknown[] = [];
    for (let round = 0; round < 50; round++) { const both = await prepare(round); failed.push(...(await Promise.allSettled(both.map((work) => work()))).flatMap((ended) => ended.status === "rejected" ? [ended.reason] : [])); }
    expect(failed).toEqual([]);
    expect(await c.store.sql("select payload_json from outbox_messages where topic = 'notification.event' and (attempts > 1 or last_error is not null) and created_at > now() - interval '2 minutes'")).toEqual([]);
  };
  const send = async () => { for (let lane = 0; lane < 3; lane++) await c.delivery.runOne("slack", c.still); };

  it.runIf(postgres)("links and unlinks while a new version is announced and the cards are looked at again", async () => {
    await c.link(slack, w.carol); await c.link(slack, w.admin); const request = await c.asked(); await c.fan(); await send();
    await rounds(async (round) => {
      const bob = await c.link(slack, w.bob); await c.store.run((channels) => channels.plan([c.store.card({ channelId: slack.id, accountId: bob }, request.id, { revision: round + 1 })], new Date()));
      // Every card that is out has not been looked at for a while, and shows an old version now.
      c.pass(1100); await send();
      await w.service().revise({ principal: w.alice, requestId: request.id, expectedRevision: round + 1, action: { kind: "send_message", text: `Version ${round + 2}` } });
      await c.store.sql("update channel_deliveries set updated_at = now() - interval '1 hour' where status = 'sent'");
      return [() => c.work(({ channels }) => channels.endLinks([bob], new Date())), () => c.fan(), send, () => c.delivery.lookAgain()];
    });
  }, 90_000);

  it.runIf(postgres)("turns a channel off and on while messages are settled", async () => {
    await c.link(slack, w.bob); await c.link(slack, w.carol); await c.link(slack, w.admin); const request = await c.asked(); await c.fan(); await send();
    const save = (state: "closing" | "on") => c.work(async ({ channels }) => { const now = (await channels.lockChannel(w.org, "slack"))!; await channels.save({ ...now, state, checkAt: new Date(), updatedAt: new Date() }); if (state === "closing") await channels.withdraw(now.id, new Date()); });
    await rounds(async (round) => {
      await save("on"); c.pass(2000); await c.work(({ channels }) => channels.refreshRequest(w.org, request.id, new Date()));
      if (round % 5 === 0) { await c.asked(`Round ${round}`); await c.raise({ kind: "test", toMembershipId: w.bob.membershipId }); }
      return [() => save("closing"), send, send, () => c.fan(), () => c.health.runOne(c.still)];
    });
  }, 90_000);

  it.runIf(postgres)("deactivates somebody while an approval is decided", async () => {
    await c.link(slack, w.carol);
    await rounds(async () => {
      await w.enabled(w.bob, true); const bob = await c.link(slack, w.bob), request = await c.asked(); await c.fan(); c.pass(2000); await send();
      const deactivate = () => w.orm.em.fork().transactional(async (tx) => {
        const run = (sql: string, args: unknown[]) => tx.getConnection().execute(sql, args, "all", tx.getTransactionContext());
        await run("select id from organizations where id = ? for no key update", [w.org]); await run("update memberships set enabled = false where id = ?", [w.bob.membershipId]);
        await new DatabaseChannelRepository(tx).endLinks([bob], new Date());
      });
      return [deactivate, () => w.decide(w.carol, request, "reject"), () => c.fan(), send];
    });
    // The cards behind the twentieth wait an hour, and are dropped then.
    c.pass(2 * HOUR); await c.fan(); await c.deliver();
    expect((await c.rows()).filter(({ status }) => status === "pending" || status === "sending")).toEqual([]);
  }, 90_000);

  it("goes over every message when a lane is a step behind the others", async () => {
    for (const who of [w.admin, w.bob, w.carol]) await c.link(slack, who);
    for (let count = 0; count < 3; count++) await c.asked(`Card ${count}`); await c.fan();
    for (let round = 0; round < 12; round++) { c.pass(1100); await Promise.all([1, 2, 3, 4].map(() => c.delivery.runOne("slack", c.still))); }
    expect([(await c.rows()).map(({ status }) => status), c.slack.platform.messages().length]).toEqual([Array.from({ length: 9 }, () => "sent"), 9]);
  });
});
