import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { JsonValue } from "../../domain/persistence-model";
import { createProjectionRebuilder } from "../../runtime/projection-rebuild";
import { withTaskQueries } from "../../runtime/task-persistence";
import { asking, onEachDatabase, timed, working, type ApprovalWorld } from "./approvals.test.support";
import { DecisionRequestEntity, TaskEventEntity } from "./entities";

/** Many agents give no times, or whole seconds, or make new message IDs whenever they are read. What they ask must be known all the same. */
onEachDatabase("what an agent wants, as its task is read", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });
  afterEach(() => w.tidy());

  const question = (id: string, text: string, messageId: string = randomUUID(), history: JsonValue[] = []): JsonValue =>
    ({ task: { id, contextId: `ctx-${id}`, history, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId, role: "ROLE_AGENT", parts: [{ text }] } } } });
  const state = async (id: string) => (await w.task(id)).state.replace("TASK_STATE_", "");
  const requestsOn = async (id: string) => (await w.orm.em.fork().find(DecisionRequestEntity, { taskId: (await w.task(id)).id }, { orderBy: { createdAt: "asc" } })).map((request) => `${request.status}: ${request.title}`);
  const thread = async (id: string) => (await withTaskQueries(w.admin, async (queries, organizationId) => queries.detail(organizationId, (await w.task(id)).id), w.orm, w.store))!.messages.map((message) => String(message.parts[0]?.value));

  it("opens the next approval of an agent that gives no times, though nobody wrote to it in between", async () => {
    await w.decide(w.bob, await w.start(w.alice, "untimed"), "reject");
    await w.observe(working("untimed")); await w.observe(asking("untimed", "Delete PRODUCTION"));
    expect([await state("untimed"), await requestsOn("untimed"), await w.refused(w.alice, { taskId: "untimed" })]).toEqual(["INPUT_REQUIRED", ["rejected: Approve untimed", "pending: Delete PRODUCTION"], "approval_open"]);
  });

  it("opens it also after the answer to its question got lost, so that the sender cannot give the approval", async () => {
    await w.send(w.alice, "start"); await w.run(question("after-loss", "Which files?"));
    await w.send(w.alice, "all of them", { taskId: "after-loss" }); await w.run(new Error("The connection broke."));
    await w.read("after-loss", working("after-loss")); expect(await state("after-loss")).toBe("WORKING");
    await w.read("after-loss", asking("after-loss"));
    expect([await requestsOn("after-loss"), await w.refused(w.alice, { taskId: "after-loss" })]).toEqual([["pending: Approve after-loss"], "approval_open"]);
  });

  it("sees in a read that the agent went on, and that it asks the same once more, in the same bytes", async () => {
    const ask = question("back", "Which region?", "ask-region"), busy = working("back"), progress: JsonValue = { statusUpdate: { taskId: "back", contextId: "ctx-back", status: { state: "TASK_STATE_WORKING" } } };
    await w.send(w.alice, "start"); await w.run(busy);
    const seen: string[] = [];
    for (const event of [ask, busy, ask, busy, ask]) { await w.read("back", event); seen.push(await state("back")); }
    expect(seen).toEqual(["INPUT_REQUIRED", "WORKING", "INPUT_REQUIRED", "WORKING", "INPUT_REQUIRED"]);
    // Reading it once more stores nothing, and an event that arrives late changes nothing.
    const events = async () => w.orm.em.fork().count(TaskEventEntity, { taskId: (await w.task("back")).id });
    const before = await events(); await w.read("back", ask); expect(await events()).toBe(before);
    await w.observe(progress); expect(await state("back")).toBe("INPUT_REQUIRED");
    // A replay decides the same.
    await createProjectionRebuilder(w.options).rebuild(w.org, (await w.task("back")).id); expect(await state("back")).toBe("INPUT_REQUIRED");
    await w.observe(working("back", undefined, "TASK_STATE_COMPLETED")); await w.read("back", ask); await w.observe(ask);
    expect(await state("back")).toBe("COMPLETED");
  });

  it("opens an approval that the agent asked for within the second of what it said before, if reads give whole seconds", async () => {
    await w.send(w.alice, "start"); await w.run(timed(working("seconds"), "2027-01-01T10:00:01.900Z"));
    // What is older than that second is still older.
    await w.read("seconds", timed(asking("seconds", "Long ago"), "2027-01-01T10:00:00Z")); expect(await requestsOn("seconds")).toEqual([]);
    await w.read("seconds", timed(asking("seconds"), "2027-01-01T10:00:01Z"));
    expect([await state("seconds"), await requestsOn("seconds"), await w.refused(w.alice, { taskId: "seconds" })]).toEqual(["INPUT_REQUIRED", ["pending: Approve seconds"], "approval_open"]);
  });

  it("shows a question once that waits, however many message IDs the agent makes for it", async () => {
    const withHistory = () => question("copies", "Which drive?", undefined, [{ messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "Which drive?" }] }, { messageId: "said", role: "ROLE_AGENT", parts: [{ text: "Looking" }] }]);
    await w.send(w.alice, "start"); await w.run(question("copies", "Which drive?"));
    for (let read = 0; read < 3; read++) await w.read("copies", withHistory());
    expect(await thread("copies")).toEqual(["start", "Which drive?", "Looking"]);
    // Somebody writes, and nobody knows what became of it. If the agent asks the same after that, it asks again. That can be while the message is on its way.
    const read = () => w.read("copies", question("copies", "Which drive?"));
    for (const [round, who] of [w.alice, w.bob].entries()) {
      const copies = ["start", "Which drive?", "Looking", ...Array(round + 1).fill("Which drive?")];
      await w.send(who, "The first one", { taskId: "copies" });
      let meanwhile: string[] = [];
      await w.run(new Error("The connection broke."), async () => { if (round) { await read(); meanwhile = await thread("copies"); } });
      await read(); await read(); await read();
      expect([await thread("copies"), meanwhile]).toEqual([copies, round ? copies : []]);
    }
    await createProjectionRebuilder(w.options).rebuild(w.org, (await w.task("copies")).id); expect(await thread("copies")).toHaveLength(5);
  });
});
