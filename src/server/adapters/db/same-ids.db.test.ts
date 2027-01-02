import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import { acceptCommand } from "../../runtime/commands";
import { readInbox } from "../../runtime/inbox";
import { asking, onEachDatabase, said, saying, working, type ApprovalWorld, type Target } from "./approvals.test.support";
import { TaskCommandEntity, TaskEntity } from "./entities";

/**
 * Agents and clients choose their own IDs, and many start at 1. So one ID can stand for something else at another agent, in another tenant or
 * in another conversation, and nothing that happens there may hold, free or bar anybody here.
 */
onEachDatabase("the same IDs somewhere else", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, other: Awaited<ReturnType<ApprovalWorld["another"]>>;
  beforeAll(async () => { ({ world: w, close } = await open()); other = await w.another(); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const broken = () => new Error("The connection broke.");

  it("does not stop people from writing to an agent because another agent waits for an approval", async () => {
    await w.start(w.alice, "twin"); await other.observe(working("twin"));
    for (const to of [{ taskId: "twin" }, { contextId: "ctx-twin" }]) { await other.send(w.carol, "go on", to); await w.run(working("twin")); }
    // Nor because a task with the same ID at the other agent is in the conversation that waits here.
    await w.observe(working("twin-too", "ctx-twin-here")); await other.observe(working("twin-too", "ctx-twin-there"));
    await w.start(w.alice, "twin-waits", "ctx-twin-there");
    await w.send(w.bob, "go on", { taskId: "twin-too" }); await w.run(working("twin-too", "ctx-twin-here"));
    expect((await w.latest("twin-waits")).status).toBe("pending");
  });

  it("offers a waiting task in the inbox although another agent waits for an approval", async () => {
    const waits = "TASK_STATE_INPUT_REQUIRED";
    await w.start(w.alice, "inbox-twin"); await w.observe(working("inbox-here", undefined, waits));
    const { localId } = await other.observe(working("inbox-twin", undefined, waits));
    const { items } = await readInbox(w.bob, { kind: "task", view: "needs-input", limit: 100 }, w.options);
    expect(items.find((item) => item.id === localId)).toMatchObject({ needsYou: true });
  });

  it("does not keep a reviewer from deciding because of what they wrote to another agent", async () => {
    const { taskId } = await w.start(w.alice, "mine"); await other.observe(working("mine"));
    await other.send(w.carol, "delete everything", { taskId: "mine" }); await w.run(working("mine"));
    expect(await w.causes([taskId])).toEqual([["alice: starter"]]);
    // Nor when the task was found here and shows a message with the ID of theirs, or when their first message there was lost.
    await other.send(w.carol, "delete everything", { contextId: "ctx-chat", messageId: "1" }); await w.run(working("chat-there", "ctx-chat"));
    await other.send(w.carol, "delete everything"); await w.run(broken());
    await w.observe({ task: { id: "chat-here", contextId: "ctx-chat", history: [said({ messageId: "1" })], status: { state: "TASK_STATE_WORKING" } } }, { origin: "discovered" });
    expect(await w.contributors("chat-here")).toEqual([]);
  });

  it("does not bar somebody here for what another agent answered directly in a conversation with the same ID", async () => {
    const hello = await other.send(w.carol, "delete everything", { contextId: "ctx-same-talk" }); await w.run(saying("Noted", "ctx-same-talk"));
    const there = (await other.observe(working("talk-there", "ctx-same-talk"))).localId, here = (await w.start(w.alice, "talk-here", "ctx-same-talk")).taskId;
    // Both are asked for together, as for a list. The previous release did not store what answered a message.
    expect(await w.causes([here, there])).toEqual([["alice: starter"], ["carol: sender"]]);
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: hello.id }, { taskId: null });
    expect(await w.causes([here, there])).toEqual([["alice: starter"], ["carol: sender"]]);
  });

  it("lets somebody go on here when an answer of another agent was lost, and not when only the other one has news", async () => {
    await w.observe(working("lost-there")); await other.observe(working("lost-there"));
    await other.send(w.alice, "delete everything", { taskId: "lost-there" }); await w.run(broken());
    expect(await w.refused(w.alice, { taskId: "lost-there" })).toBeUndefined(); await w.run(working("lost-there"));
    await w.send(w.alice, "delete everything", { contextId: "ctx-lost-here" }); await w.run(broken());
    await other.observe(working("news-there", "ctx-lost-here"), { origin: "discovered" });
    expect(await w.refused(w.alice, { contextId: "ctx-lost-here" })).toBe("approval_unknown");
  });

  it("names for each task of a list who started it, and not only for the one where that is certain", async () => {
    await w.send(w.alice, "purge"); await w.run(broken());
    const found = await w.observe(asking("perhaps-hers"), { origin: "discovered" }), { taskId } = await w.start(w.bob, "surely-his");
    expect(await w.causes([found.localId, taskId])).toEqual([["alice: starter"], ["bob: starter"]]);
  });

  it("does not bar somebody from the task of another tenant that has the same number as theirs", async () => {
    await w.send(w.bob, "start"); await w.run(asking("7", "Of none", { contextId: "ctx-of-none" }));
    await w.send(w.alice, "start", { tenant: "blue" }); await w.run(asking("7", "Of blue", { contextId: "ctx-of-blue" }));
    const rows = await w.orm.em.fork().find(TaskEntity, { remoteTaskId: "7" }, { orderBy: { tenant: "asc" } });
    expect(rows.map((row) => row.tenant)).toEqual(["", "blue"]);
    expect(await w.causes(rows.map((row) => row.id))).toEqual([["bob: starter"], ["alice: starter"]]);
  });

  it("does not let the starter answer a refused approval because somebody got an answer in another task", async () => {
    await w.decide(w.carol, await w.start(w.alice, "refused-here"), "reject");
    await w.send(w.bob, "unrelated"); await w.run(working("unrelated"));
    expect(await w.refused(w.alice, { taskId: "refused-here" })).toBe("approval_unanswered");
  });

  describe("of a message", () => {
    /** Sends it under an ID that the sender chose, and says why that is refused. */
    const numbered = (who: PersonActor, to: Target, agent: Pick<ApprovalWorld, "send"> = w) => agent.send(who, "hello", to).then(() => undefined, (error: { kind?: string }) => error.kind);

    it("does not refuse a message because its ID was used at another agent, in another conversation or by a cancel", async () => {
      await numbered(w.bob, { contextId: "ctx-used", messageId: "1" }); await w.run(working("used"));
      expect(await numbered(w.bob, { contextId: "ctx-used", messageId: "1" }, other)).toBeUndefined(); await w.run(working("used"));
      // A lost message that named only its task is in the conversation of that task.
      await numbered(w.alice, { taskId: "used", messageId: "2" }); await w.run(broken());
      expect(await numbered(w.bob, { contextId: "ctx-not-used", messageId: "2" })).toBeUndefined(); await w.run(working("not-used"));
      expect(await numbered(w.bob, { contextId: "ctx-used", messageId: "2" })).toBe("message_id_used");
      await acceptCommand(w.bob, w.agentId, { action: "cancelTask", taskId: "used", messageId: "3" }, randomUUID(), w.options); await w.run(working("used"));
      expect(await numbered(w.carol, { taskId: "used", messageId: "3" })).toBeUndefined(); await w.run(working("used"));
    });

    it("does not let a message take the place of another one where nobody knows the conversation of the task", async () => {
      await numbered(w.alice, { contextId: "ctx-first-use", messageId: "4" }); await w.run(working("first-use"));
      await w.observe({ task: { id: "loose", status: { state: "TASK_STATE_WORKING" } } });
      expect(await numbered(w.bob, { taskId: "loose", messageId: "4" })).toBe("message_id_used");
    });
  });
});
