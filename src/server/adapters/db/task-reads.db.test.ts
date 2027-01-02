import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "../../application/services/agent-approval";
import type { JsonValue } from "../../domain/persistence-model";
import { detailView, readDecision } from "../../runtime/decisions";
import { createProjectionRebuilder } from "../../runtime/projection-rebuild";
import { refreshTaskHistory } from "../../runtime/task-history";
import { withTaskQueries } from "../../runtime/task-persistence";
import { asking, onEachDatabase, saying, timed, working, type ApprovalWorld } from "./approvals.test.support";
import { readLatestPrompt } from "./content-projections";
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
  /** What the agent asks now, as far as Taskbay knows. */
  const asks = async (id: string) => (await readLatestPrompt(w.orm.em.fork(), await w.task(id)))?.parts[0]?.value;
  /** What becomes of an approved text when the worker gets to it. */
  const outcome = async (id: string, { execution }: Awaited<ReturnType<ApprovalWorld["decide"]>>) => { await w.run(working(id)); const { status, errorKind } = await w.command(execution!.commandId); return errorKind ?? status; };
  const STAGING = "Delete the staging copy?", PRODUCTION = "Delete the PRODUCTION database?";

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
    // Somebody writes, and nobody knows what became of it. If the agent asks the same after that, it asks again. While the message is on its way, nothing says that yet.
    const read = () => w.read("copies", question("copies", "Which drive?"));
    for (const [round, who] of [w.alice, w.bob].entries()) {
      const copies = ["start", "Which drive?", "Looking", ...Array(round + 1).fill("Which drive?")];
      await w.send(who, "The first one", { taskId: "copies" });
      let meanwhile: string[] = [];
      await w.run(new Error("The connection broke."), async () => { if (round) { await read(); meanwhile = await thread("copies"); } });
      await read(); await read(); await read();
      expect([await thread("copies"), meanwhile]).toEqual([copies, round ? copies.slice(0, -1) : []]);
    }
    await createProjectionRebuilder(w.options).rebuild(w.org, (await w.task("copies")).id); expect(await thread("copies")).toHaveLength(5);
  });

  it("stays with the question of now when an earlier one arrives once more without a time, and sends no text that was approved for that one", async () => {
    for (const source of ["webhook", "stream"] as const) {
      const id = `late-${source}`, first = question(id, STAGING, "first");
      await w.send(w.alice, "start"); await w.run(first);
      await w.send(w.carol, "Not that one, please go on", { taskId: id });
      let proposal!: Awaited<ReturnType<ApprovalWorld["propose"]>>;
      await w.run(question(id, PRODUCTION, "second"), undefined, async () => { proposal = await w.propose(w.alice, id, "Yes, delete it"); });
      await w.observe(first, { source });
      expect(await asks(id), source).toBe(PRODUCTION);
      expect(await outcome(id, await w.decide(w.bob, proposal, "approve")), source).toBe("approval_open");
      // If the agent really goes back to it, the next read says so.
      await w.read(id, first); expect(await asks(id), source).toBe(STAGING);
    }
  });

  it("stays with the question that came while a message was on its way, though the answer to the message still shows the one before", async () => {
    const region = question("overtaken", "Which region?", "first"), drive = question("overtaken", "Which drive?", "third");
    await w.send(w.alice, "start"); await w.run(region);
    await w.send(w.alice, "Europe", { taskId: "overtaken" });
    await w.run(region, undefined, () => w.observe(asking("overtaken", undefined, { messageId: "second" }), { source: "webhook" }));
    expect(await asks("overtaken")).toBe("May I?");
    expect(await outcome("overtaken", await w.decide(w.bob, await w.latest("overtaken"), "approve"))).toBe("succeeded");
    // An answer that goes back to an earlier question counts if nothing overtook it.
    await w.observe(drive); await w.send(w.carol, "Back, please", { taskId: "overtaken" }); await w.run(region);
    expect(await asks("overtaken")).toBe("Which region?");
  });

  it("compares the history that somebody loads like any other read", async () => {
    const first = question("loaded", STAGING, "first");
    const load = async (answer: JsonValue, meanwhile?: () => Promise<unknown>) => refreshTaskHistory(w.alice, (await w.task("loaded")).id, {}, { ...w.options, gateway: { get: async () => { await meanwhile?.(); return answer; } } });
    await w.send(w.alice, "start"); await w.run(first); await w.send(w.carol, "Not that one, please go on", { taskId: "loaded" });
    // The next question arrives while the agent is asked for the history.
    await expect(load(first, () => w.run(question("loaded", PRODUCTION, "second")))).rejects.toMatchObject({ status: 409, kind: "task_changed" });
    expect(await asks("loaded")).toBe(PRODUCTION);
    // Otherwise it shows what the agent wants now, also in the same bytes as before.
    await load(working("loaded")); expect(await state("loaded")).toBe("WORKING");
    await load(first); expect([await state("loaded"), await asks("loaded")]).toEqual(["INPUT_REQUIRED", STAGING]);
    await load(working("loaded")); expect(await state("loaded")).toBe("WORKING");
  });

  it("opens no second request for what was just approved because a read shows it under another ID while the approved text is on its way", async () => {
    for (const [id, answer] of [["direct", saying("On it", "ctx-direct")], ["lost", new Error("The connection broke.")]] as const) {
      const request = await w.start(w.alice, id); await w.decide(w.bob, request, "approve");
      await w.run(answer, undefined, () => w.read(id, asking(id)));
      expect(await requestsOn(id), id).toEqual([`approved: Approve ${id}`]);
      // If it still asks after that, it asks again.
      await w.read(id, asking(id)); expect(await requestsOn(id), id).toEqual([`approved: Approve ${id}`, `pending: Approve ${id}`]);
    }
  });

  it("opens a request that was repeated while a message to the conversation was on its way, also if reads give whole seconds", async () => {
    const at = (second: string, messageId: string) => timed(asking("coarse", undefined, { messageId }), `2027-01-01T10:00:${second}Z`);
    await w.send(w.alice, "start"); await w.run(at("01.100", "one")); await w.decide(w.bob, await w.latest("coarse"), "reject");
    await w.send(w.carol, "Please ask again", { contextId: "ctx-coarse" });
    await w.run(saying("I ask again", "ctx-coarse"), undefined, () => w.observe(at("09.700", "two")));
    await w.read("coarse", at("09", "two"));
    expect([await requestsOn("coarse"), await w.refused(w.carol, { taskId: "coarse" })]).toEqual([["rejected: Approve coarse", "pending: Approve coarse"], "approval_open"]);
  });

  it("knows another question by the media type or the file name of a part alone", async () => {
    const ask = (id: string, part: JsonValue): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "May I?" }, part] } } } });
    const data = { title: "Delete PRODUCTION", action: { kind: "send_message", text: "Yes" } };
    await w.send(w.alice, "start"); await w.run(ask("media", { data, mediaType: "application/json" })); expect(await requestsOn("media")).toEqual([]);
    await w.read("media", ask("media", { data, mediaType: APPROVAL_REQUEST_MEDIA_TYPE })); expect(await requestsOn("media")).toEqual(["pending: Delete PRODUCTION"]);

    const file = (filename: string) => ask("files", { url: "https://files.test/1", filename });
    await w.send(w.alice, "start"); await w.run(file("staging.sql"));
    const proposal = await w.propose(w.alice, "files", "Yes, delete it"), mark = detailView((await readDecision(w.bob, proposal.id, w.options))!, w.bob).question!.mark;
    await w.read("files", file("staging.sql")); await w.read("files", file("PRODUCTION.sql"));
    // Neither who has the page of before open, nor whose mark is of another release, answers the new question unseen.
    for (const question of [mark, "a mark of another release"])
      await expect(w.decide(w.bob, proposal, "edit", { edit: { kind: "send_message", text: "Yes, delete it." }, question })).rejects.toMatchObject({ status: 409 });
    expect(await outcome("files", await w.decide(w.bob, proposal, "approve"))).toBe("approval_open");
  });
});
