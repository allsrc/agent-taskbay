import { expect, it } from "vitest";
import { onEachDatabase, pause } from "../../adapters/db/approvals.test.support";
import { createDecisionService } from "../decisions";
import { createNotificationFanout } from "../notification-delivery";
import { pressSuite } from "./presses.test.support";

onEachDatabase("presses at the same moment", (open, postgres) => {
  const s = pressSuite(open);
  /** PGlite has one connection, so there only the order of the statements differs. */
  const ROUNDS = postgres ? 50 : 10;
  /** Three workers look until nothing waits. Whoever throws fails the test: a fault here would be a deadlock, or a press that two of them noted. */
  const workers = async (inbox?: ReturnType<typeof s.inbox>) => { const acted = await Promise.all([s.act(inbox), s.act(inbox), s.act(inbox)]); return acted[0] + acted[1] + acted[2] + await s.act(); };
  const round = async () => { await s.store.sql("delete from security_rate_buckets"); const request = await s.asked(); await s.send(request.id, [s.w.bob, s.w.carol]); return request; };

  it("end as one decision, when two people press and a third decides on the page", async () => {
    const { w } = s, won = { chat: 0, page: 0 };
    await s.link(w.bob); await s.link(w.carol);
    for (let n = 0; n < ROUNDS; n++) {
      const request = await round();
      await Promise.all([s.press(s.card("U-BOB"), "approve"), s.press(s.card("U-CAROL"), "reject")]);
      const onPage = () => w.decide(w.admin, request, "approve").then(() => "decided", (error: { status: number }) => error.status);
      // The first two rounds show how each of them ends. In the others the page starts a little later each time, and chance decides.
      const [acted, page] = n === 0 ? await onPage().then(async (page) => [await workers(), page] as const) : n === 1 ? await workers().then(async (acted) => [acted, await onPage()] as const)
        : await Promise.all([workers(), pause(n % 5 * 4).then(onPage)]);
      expect(acted).toBe(2);
      const { decisions, commands, refusals, recorded, status, waiting } = await s.became(request.id), chat = page === "decided" ? 0 : 1;
      expect({ decisions: decisions.length, commands, refusals, recorded: recorded.length, status, waiting, page }, `round ${n}`).toEqual({ decisions: 1, commands: status === "approved" ? 1 : 0, refusals: Array(2 - chat).fill("already_decided"), recorded: chat,
        status: decisions[0] === "approve" ? "approved" : "rejected", waiting: 0, page: chat ? 409 : "decided" });
      won[chat ? "chat" : "page"]++;
      await w.tidy();
    }
    expect(Math.min(won.chat, won.page), "both ways were tried").toBeGreaterThan(0);
  }, 60_000);

  it("are acted on in their order, when one person presses both buttons", async () => {
    await s.link(s.w.bob); await s.link(s.w.carol);
    const real = createDecisionService(s.w.options);
    for (let n = 0; n < ROUNDS / 2; n++) {
      const request = await round(), on = s.card("U-BOB"), [first, second] = n % 2 ? ["approve", "reject"] as const : ["reject", "approve"] as const;
      await s.press(on, first); await s.press(on, second); await s.press(on, second);
      // The first one is slow, so another worker has every chance to take the second.
      expect(await workers(s.inbox({ decisions: { decide: async (input) => { if (input.outcome === first) await pause(30); return real.decide(input); } } }))).toBe(3);
      expect(await s.became(request.id), `round ${n}`).toMatchObject({ decisions: [first], refusals: ["already_decided", "already_decided"], recorded: [`slack:${first}`], waiting: 0 });
      await s.w.tidy();
    }
  }, 60_000);

  it("wait for nobody for ever, whatever else happens to the channel, the link and the person", async () => {
    const { w } = s, fanout = createNotificationFanout({ orm: w.orm });
    await s.link(w.bob); await s.link(w.carol);
    const linkOf = async () => (await s.work(({ channels }) => channels.accountsOf(w.org, [w.bob.membershipId]))).map(({ id }) => id);
    for (let n = 0; n < ROUNDS; n++) {
      const request = await round(), links = await linkOf(), others = [
        () => s.work(({ channels }) => channels.endLinks(links, new Date())),
        () => s.work(async ({ channels }) => { const stored = (await channels.lockChannel(w.org, "slack"))!; await channels.save({ ...stored, state: "closing" }); await channels.withdraw(stored.id, new Date()); }),
        () => w.enabled(w.bob, false),
        () => w.service().revise({ principal: w.carol, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Yes, 20 EUR" } }).catch((error: { status?: number }) => { if (error.status !== 409) throw error; }),
      ];
      await Promise.all([s.press(s.card("U-BOB"), "approve"), s.press(s.card("U-CAROL"), "approve")]);
      const [acted] = await Promise.all([workers(), others[n % others.length]!(), s.work(({ channels }) => channels.refreshRequest(w.org, request.id, new Date())), fanout.runOne(), s.deliver()]);
      expect(acted).toBe(2);
      const { decisions, commands, refusals, recorded, waiting } = await s.became(request.id);
      expect([decisions.length + refusals.length, waiting, decisions.length <= 1, commands, recorded.length], `round ${n}: ${refusals.join()}`).toEqual([2, 0, true, decisions.length, decisions.length]);
      await s.store.sql("update channels set state = 'on'"); await w.enabled(w.bob, true);
      if (!(await linkOf()).length) await s.link(w.bob);
      if ((await w.request(request.id)).status === "pending") await w.decide(w.admin, { id: request.id, currentRevision: (await w.request(request.id)).currentRevision }, "reject");
      await w.tidy();
    }
  }, 60_000);
});
