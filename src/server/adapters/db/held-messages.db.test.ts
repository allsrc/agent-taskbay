import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import type { JsonValue } from "../../domain/persistence-model";
import { readInbox } from "../../runtime/inbox";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";

/** What holds a message or an approved text, and what the inbox says about it, where `approval-gate` shows only the plain case. */
onEachDatabase("a message or an approved text that has to wait", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const waiting = (id: string, contextId?: string) => working(id, contextId, "TASK_STATE_INPUT_REQUIRED");
  const inbox = async (who: PersonActor, localId: string) => (await readInbox(who, { kind: "task", view: "needs-input", limit: 100 }, w.options)).items.find((item) => item.id === localId);
  /** The approved text stays here, and the reviewer is told that a newer request came in between. */
  const overtaken = async (commandId: string) => {
    const before = w.delivered.length; await w.run(working("not reached")); expect(w.delivered).toHaveLength(before);
    expect(await w.command(commandId)).toMatchObject({ status: "rejected", errorKind: "approval_open", lastError: expect.stringContaining("Decide its newer request") });
  };

  it("does not send an approved text after somebody else said no to the same question", async () => {
    const { execution } = await w.decide(w.bob, await w.start(w.alice, "no-after-yes"), "approve");
    for (const title of ["Something else", "Approve no-after-yes"]) { await w.observe(asking("no-after-yes", title)); await w.decide(w.carol, await w.latest("no-after-yes"), "reject"); }
    await overtaken(execution!.commandId);
  });

  it("does not send an approved text while another proposal for the task waits for a decision", async () => {
    const { execution } = await w.decide(w.bob, await w.start(w.alice, "or-this"), "approve");
    await w.propose(w.alice, "or-this", "Or this?");
    await overtaken(execution!.commandId);
  });

  it("sends an approved answer also when the agent said something else beside its question", async () => {
    const status = { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: "ask", role: "ROLE_AGENT", parts: [{ text: "Which drive?" }] } };
    await w.observe({ task: { id: "beside", contextId: "ctx-beside", status } });
    await w.observe({ task: { id: "beside", contextId: "ctx-beside", history: [status.message, { messageId: "more", role: "ROLE_AGENT", parts: [{ text: "By the way" }] }], status } });
    const { execution } = await w.decide(w.bob, await w.propose(w.alice, "beside", "The first"), "approve");
    await w.observe({ statusUpdate: { taskId: "beside", contextId: "ctx-beside", status: { ...status, timestamp: new Date().toISOString() } } } as JsonValue);
    await w.run(working("beside"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  it("does not send a message when an approval opened and ran out while it waited", async () => {
    await w.observe(working("ran-out")); const { id } = await w.send(w.bob, "written before it", { taskId: "ran-out" });
    await w.observe(asking("ran-out")); await w.expire((await w.latest("ran-out")).id); await w.run(working("ran-out"));
    expect(await w.command(id)).toMatchObject({ status: "rejected", errorKind: "approval_open" });
  });

  it("points a refused sender to the newest request, not to one that was settled before", async () => {
    await w.decide(w.carol, await w.start(w.alice, "asked-twice"), "reject");
    await w.observe(asking("asked-twice", "Newer")); const newer = await w.latest("asked-twice"); await w.decide(w.carol, newer, "reject");
    await expect(w.send(w.alice, "yes", { taskId: "asked-twice" })).rejects.toMatchObject({ kind: "approval_unanswered", details: { requests: [{ id: newer.id }] } });
  });

  it("offers a task for an answer in the inbox as soon as the one beside it that waited for an approval is finished", async () => {
    await w.start(w.alice, "finished"); const { localId } = await w.observe(waiting("goes-on", "ctx-finished"));
    expect(await inbox(w.bob, localId)).toMatchObject({ blocked: "approval_open" });
    await w.observe(working("finished", undefined, "TASK_STATE_COMPLETED"));
    expect(await inbox(w.bob, localId)).toMatchObject({ needsYou: true });
    expect(await w.refused(w.alice, { taskId: "goes-on" })).toBeUndefined(); await w.run(waiting("goes-on", "ctx-finished"));
  });

  it("does not offer a task for an answer in the inbox while its approval is open, also when nobody knows its conversation", async () => {
    const event = asking("loose") as { task: { contextId?: string } }; delete event.task.contextId;
    const { localId } = await w.observe(event as JsonValue);
    expect(await inbox(w.bob, localId)).toMatchObject({ blocked: "approval_open", needsYou: false });
    expect(await w.refused(w.bob, { taskId: "loose" })).toBe("approval_open");
  });
});
