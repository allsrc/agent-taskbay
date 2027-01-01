import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { acceptCommand } from "../../runtime/commands";
import { readInbox } from "../../runtime/inbox";
import { asking, onEachDatabase, pause, said, saying, working, type ApprovalWorld } from "./approvals.test.support";
import { SyncCursorEntity, TaskCommandEntity } from "./entities";

/**
 * When the answer to a message is lost, its sender waits until something is known. `lost-answers` shows that for one conversation. Here other
 * things happen elsewhere or in another order, and some rows are as the previous release wrote them.
 */
onEachDatabase("a message that got lost, or that the previous release sent", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const broken = () => new Error("The connection broke.");
  /** Turns a command into one that a process of the previous release stored. */
  const older = (id: string, changes: Partial<Pick<TaskCommandEntity, "taskId" | "actorUserId" | "dispatchedAt">>) => w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id }, changes);

  it("is not forgotten because of what happens in another conversation, or because somebody cancels", async () => {
    await w.observe(working("waits")); const lost = await w.send(w.alice, "delete everything", { contextId: "ctx-waits" }); await w.run(broken());
    const stillWaits = async (why: string) => expect(await w.refused(w.alice, { contextId: "ctx-waits" }), why).toBe("approval_unknown");
    await w.observe({ task: { id: "far", contextId: "ctx-far", history: [said(lost)], status: { state: "TASK_STATE_WORKING" } } }); await stillWaits("a task elsewhere shows a message with its ID");
    await w.send(w.bob, "hello", { contextId: "ctx-far" }); await w.run(saying("Hello", "ctx-far")); await stillWaits("somebody got an answer elsewhere");
    await acceptCommand(w.bob, w.agentId, { action: "cancelTask", taskId: "waits" }, randomUUID(), w.options); await pause(); await w.run(working("waits")); await stillWaits("somebody tried to cancel");
  });

  it("stops its sender also in a task whose conversation nobody knows", async () => {
    await w.observe({ task: { id: "loose", status: { state: "TASK_STATE_WORKING" } } });
    await w.send(w.alice, "delete everything", { taskId: "loose" }); await w.run(broken());
    expect(await w.refused(w.alice, { taskId: "loose" })).toBe("approval_unknown");
  });

  it("does not hold its sender when the task it started was found while it was on its way", async () => {
    await w.send(w.alice, "delete it", { contextId: "ctx-found" });
    await w.run(broken(), () => w.observe(working("found"), { origin: "discovered" }));
    expect(await w.refused(w.alice, { contextId: "ctx-found" })).toBeUndefined(); await w.run(working("found"));
  });

  it("does not hold a reviewer whose approval got lost, because anybody else may answer then", async () => {
    await w.decide(w.bob, await w.start(w.alice, "reviewed"), "approve"); await w.run(broken());
    expect(await w.refused(w.bob, { taskId: "reviewed" })).toBeUndefined(); await w.run(working("reviewed"));
  });

  it("is waited for, and not for ever, also when the previous release sent it and noted neither who wrote it nor when it left", async () => {
    await w.send(w.alice, "hello", { contextId: "ctx-older" }); const second = await w.send(w.alice, "delete everything", { contextId: "ctx-older" });
    // The task of the first one is stored after the second one was accepted, and before it is sent.
    await w.run(working("older-first", "ctx-older")); await w.run(broken()); await older(second.id, { dispatchedAt: null, actorUserId: null });
    expect(await w.refused(w.alice, { contextId: "ctx-older" })).toBe("approval_unknown");
    await w.observe(working("older-next", "ctx-older"), { origin: "discovered" });
    expect(await w.refused(w.alice, { contextId: "ctx-older" })).toBeUndefined(); await w.run(working("older-next", "ctx-older"));
  });

  it("tells its sender to look again also at the moment in which the task is being read", async () => {
    const { localId } = await w.observe(working("being-read", undefined, "TASK_STATE_INPUT_REQUIRED")); await w.send(w.alice, "delete it", { taskId: "being-read" }); await w.run(broken());
    await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: localId }, { status: "syncing" });
    const { items } = await readInbox(w.alice, { kind: "task", view: "needs-input", limit: 100 }, w.options);
    expect(items.find((item) => item.id === localId)).toMatchObject({ blocked: "approval_unknown", readAgain: true });
  });

  it("does not make its sender the starter of a task that was there before it left, or that was found days later", async () => {
    await w.send(w.alice, "purge"); await w.observe(asking("there-before"), { origin: "discovered" }); await w.run(broken());
    expect(await w.contributors("there-before")).toEqual([]);
    await w.send(w.alice, "delete it", { contextId: "ctx-days-later" }); await w.run(broken()); await w.aged();
    await w.observe(asking("days-later"), { origin: "discovered" });
    expect(await w.contributors("days-later")).toEqual(["alice: sender"]);
  });

  it("counts for the task that answered it and for no other, also when the previous release noted that only in the answer", async () => {
    const message = await w.send(w.alice, "start", { contextId: "ctx-two" }); await w.run(working("two-hers", "ctx-two"));
    await w.send(w.bob, "start", { contextId: "ctx-two" }); await w.run(working("two-his", "ctx-two"));
    await older(message.id, { taskId: null });
    expect([await w.contributors("two-hers"), await w.contributors("two-his")]).toEqual([["alice: starter"], ["bob: starter"]]);
  });
});
