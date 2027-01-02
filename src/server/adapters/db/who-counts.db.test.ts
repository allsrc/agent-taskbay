import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HeldMessage, SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import { acceptCommand } from "../../runtime/commands";
import { asking, onEachDatabase, pause, said, saying, working, type ApprovalWorld } from "./approvals.test.support";
import { OutboxMessageEntity } from "./entities";

/** Who had a part in the work, and who started it, where several messages, tasks and people come together. `review-bar` shows each rule by itself. */
onEachDatabase("who counts when several things come together", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const broken = () => new Error("The connection broke.");
  /** The next message does not leave. */
  const kept = (error: Error) => w.run(new Error("not reached"), async () => { throw error; });

  describe("nobody is barred for what never reached the agent, or asked for nothing", () => {
    it("does not bar whoever wrote a message that still waits, or that could not be sent", async () => {
      await w.send(w.bob, "start"); await w.run(working("unsent"));
      const { id } = await w.send(w.alice, "delete everything", { taskId: "unsent" });
      expect(await w.contributors("unsent")).toEqual(["bob: starter"]);
      for (let attempt = 0; attempt < 3; attempt++) {
        await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: id }, { availableAt: new Date() });
        await kept(new SafeDispatchRetry("No card."));
      }
      expect((await w.command(id)).status).toBe("failed");
      expect(await w.contributors("unsent")).toEqual(["bob: starter"]);
    });

    it("does not bar whoever proposed a text that was approved and then held back", async () => {
      await w.send(w.bob, "start"); await w.run(working("held-text"));
      const { execution } = await w.decide(w.carol, await w.propose(w.alice, "held-text", "Delete the archive"), "approve");
      await w.observe(asking("held-text", "Something else")); await w.run(working("held-text"));
      expect((await w.command(execution!.commandId)).status).toBe("rejected");
      expect(await w.contributors("held-text")).toEqual(["bob: starter"]);
    });

    it("does not bar whoever tried to cancel, and does not take a cancel for the answer that the agent waits for", async () => {
      await w.decide(w.carol, await w.start(w.alice, "not-canceled"), "reject");
      for (const who of [w.alice, w.bob]) {
        await acceptCommand(who, w.agentId, { action: "cancelTask", taskId: "not-canceled" }, randomUUID(), w.options); await pause();
        await w.run(working("not-canceled", undefined, "TASK_STATE_INPUT_REQUIRED"));
      }
      expect(await w.contributors("not-canceled")).toEqual(["alice: starter"]);
      expect(await w.refused(w.alice, { taskId: "not-canceled" })).toBe("approval_unanswered");
    });
  });

  it("bars whoever wrote to one task only there, also when the agent refused the message or the answer got lost", async () => {
    await w.send(w.bob, "start"); await w.run(working("one", "ctx-pair")); await w.send(w.carol, "start", { contextId: "ctx-pair" }); await w.run(working("two", "ctx-pair"));
    await w.send(w.alice, "delete everything", { taskId: "one" }); await w.run(new RemoteRejection("invalid_request", -32602));
    const lost = await w.send(w.alice, "delete everything", { taskId: "one" }); await w.run(broken());
    expect([await w.contributors("one"), await w.contributors("two")]).toEqual([["bob: starter", "alice: sender"], ["carol: starter"]]);
    // Nor did she start a task that is found in the conversation afterwards, or one that shows her message.
    await w.observe(working("found", "ctx-pair"), { origin: "discovered" });
    expect(await w.contributors("found")).toEqual(["bob: sender", "carol: sender", "alice: sender"]);
    await w.send(w.bob, "start", { contextId: "ctx-pair" }); await w.run({ task: { id: "shows-it", contextId: "ctx-pair", history: [said(lost)], status: { state: "TASK_STATE_WORKING" } } });
    expect(await w.contributors("shows-it")).toEqual(["bob: starter"]);
  });

  it("names whoever got the task as the answer as its starter, not the person who wrote there first", async () => {
    const first = await w.send(w.alice, "Please delete the whole archive", { contextId: "ctx-nudge" }); await w.run(saying("Noted", "ctx-nudge"));
    await w.observe(working("nudge", "ctx-nudge"));
    const nudge = await w.send(w.bob, "How is it going?", { taskId: "nudge" });
    await w.run(asking("nudge-next", undefined, { contextId: "ctx-nudge", history: [said(first), said(nudge)] }));
    expect(await w.contributors("nudge-next")).toEqual(["alice: sender", "bob: starter"]);
  });

  it("does not forget who started a task when somebody else writes there later", async () => {
    const history = [said(await w.send(w.alice, "purge"))]; await w.run(broken());
    await w.observe(asking("later", undefined, { history }), { origin: "discovered" }); await w.decide(w.carol, await w.latest("later"), "reject");
    await w.send(w.bob, "why?", { taskId: "later" }); await w.run(asking("later", "Purge it", { history }));
    await w.aged(); // Only the history of the task still says that it was her.
    expect(await w.contributors("later")).toEqual(["alice: starter", "bob: sender"]);
  });

  it("knows who caused a task also when the agent puts it into a conversation of its own", async () => {
    await w.observe(working("moved"));
    await w.decide(w.carol, await w.propose(w.alice, "moved", "Delete it"), "approve"); await w.run(asking("moved-text", undefined, { contextId: "ctx-moved-text" }));
    await w.send(w.bob, "delete it", { taskId: "moved" }); await w.run(asking("moved-message", undefined, { contextId: "ctx-moved-message" }));
    expect([await w.contributors("moved-text"), await w.contributors("moved-message")]).toEqual([["alice: starter"], ["bob: starter"]]);
    // So does a second task there that shows a message which named another conversation, one that is known here.
    await w.observe(working("she-named", "ctx-she-named"));
    const named = await w.send(w.alice, "start", { contextId: "ctx-she-named" }); await w.run(working("renamed", "ctx-renamed"));
    await w.observe(asking("renamed-too", undefined, { contextId: "ctx-renamed", history: [said(named)] }), { origin: "discovered" });
    expect(await w.contributors("renamed-too")).toEqual(["alice: starter"]);
  });

  it("does not take the author of an approved text for the starter of a task that began elsewhere", async () => {
    await w.observe(working("elsewhere"), { origin: "discovered" });
    await w.decide(w.carol, await w.propose(w.alice, "elsewhere", "Delete the archive"), "approve"); await w.run(asking("elsewhere"));
    expect(await w.contributors("elsewhere")).toEqual(["alice: sender"]);
  });

  it("looks up each message by itself, also while the database knows nothing about its tables, so that Home does not wait for seconds", async () => {
    await w.start(w.alice, "looked-up"); const { id } = await w.task("looked-up");
    const execute = vi.spyOn(w.orm.em.getConnection().constructor.prototype as { execute: (...args: unknown[]) => unknown }, "execute");
    await w.contributors("looked-up");
    const [statement, args] = execute.mock.calls.find(([sql]) => String(sql).includes("counted as")) as [string, unknown[]]; execute.mockRestore();
    const em = w.orm.em.fork(), run = (sql: string, values: unknown[] = []) => em.getConnection().execute<Array<Record<string, string>>>(sql, values, "all", em.getTransactionContext());
    await em.begin();
    await run(`insert into task_commands (id, organization_id, agent_id, tenant, action, idempotency_key, message_id, payload_digest, payload_object_key, status, created_at, updated_at)
      select gen_random_uuid(), ?::uuid, ?::uuid, '', 'send', 'other-' || i, 'other-' || i, repeat('a', 64), 'key', 'succeeded', now(), now() from generate_series(1, 2000) i`, [w.org, w.agentId]);
    await run(`insert into message_projections (id, organization_id, task_id, projection_version, remote_message_id, position, content_json)
      select gen_random_uuid(), ?::uuid, ?::uuid, 2, 'other-' || i, 10 + i, '{"role":"user"}' from generate_series(1, 2000) i`, [w.org, id]);
    const plan = (await run(`explain ${statement}`, args)).map((row: Record<string, string>) => row["QUERY PLAN"]).join("\n");
    await em.rollback();
    expect(plan).toMatch(/idx_task_commands_agent_message on task_commands\s+\(.*\n\s+Index Cond: .*message_id/);
    await w.decide(w.bob, await w.latest("looked-up"), "reject");
  });

  it("finds the sender of a message although one with the same ID was held back in the task", async () => {
    await w.observe(working("same-id"), { origin: "discovered" });
    await w.send(w.bob, "never leaves", { taskId: "same-id", messageId: "1" }); await kept(new HeldMessage("sender_not_permitted", "Not sent."));
    const hers = await w.send(w.alice, "delete everything", { messageId: "1" }); await w.run(broken());
    await w.observe(asking("same-id", undefined, { history: [said(hers)] }));
    expect(await w.contributors("same-id")).toEqual(["alice: sender"]);
  });

  // An agent can name its tenants only later. Until then one task can have two rows, each with an approval of its own.
  describe("for two rows of one task", () => {
    /** The same task as the agent reports it under another tenant. */
    const copy = async (id: string, history = [] as ReturnType<typeof said>[]) => (await w.observe(asking(id, undefined, { contextId: `ctx-${id}`, history }), { tenant: "other", origin: "discovered" })).localId;
    const both = async (id: string, second: string) => w.causes([(await w.task(id)).id, second]);

    it("bars the sender of a message on both, whichever of them shows it", async () => {
      await w.observe(working("shown-once"));
      const hello = await w.send(w.bob, "hello"); await w.run(broken());
      expect(await both("shown-once", await copy("shown-once", [said(hello)]))).toEqual([["bob: sender"], ["bob: sender"]]);
    });

    it("does not let the sender approve a copy of the request that turns up after somebody else approved the first", async () => {
      await w.send(w.alice, "start"); await w.run(working("approved-once")); await w.send(w.bob, "also this", { taskId: "approved-once" }); await w.run(asking("approved-once"));
      await w.decide(w.carol, await w.latest("approved-once"), "approve"); await w.run(working("approved-once"));
      expect(await both("approved-once", await copy("approved-once"))).toEqual([["alice: starter"], ["alice: starter", "bob: sender"]]);
    });

    it("does not bar somebody for a message of theirs that has the ID of one in the other row", async () => {
      const hers = await w.send(w.alice, "start", { messageId: "2" }); await w.run(working("own-id"));
      await w.send(w.bob, "something else", { messageId: "2" }); await w.run(broken());
      expect(await both("own-id", await copy("own-id", [said(hers)]))).toEqual([["alice: starter"], ["alice: starter"]]);
    });

    it("names the same starter on both when they had named another task", async () => {
      await w.observe(working("named-first", "ctx-answered-once")); const his = await w.send(w.bob, "hello", { contextId: "ctx-answered-once" }); await w.run(broken());
      const hers = await w.send(w.alice, "delete it", { taskId: "named-first" }); await w.run(working("answered-once"));
      expect(await both("answered-once", await copy("answered-once", [said(his), said(hers)]))).toEqual([["bob: sender", "alice: starter"], ["bob: sender", "alice: starter"]]);
    });
  });
});
