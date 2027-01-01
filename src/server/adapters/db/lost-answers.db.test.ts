import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import type { RemoteTaskGateway } from "../../application/ports/remote-tasks";
import { storedId } from "../../application/services/storable-event";
import type { JsonValue } from "../../domain/persistence-model";
import { startAgUiRun } from "../../runtime/ag-ui";
import { acceptCommand, waitForCommand } from "../../runtime/commands";
import { readConversationApprovals } from "../../runtime/decisions";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { trackRemoteTask } from "../../runtime/discovery";
import { readInbox } from "../../runtime/inbox";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { createTaskObserver } from "../../runtime/task-persistence";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, saying, working, type ApprovalWorld, type Target } from "./approvals.test.support";
import { MessageProjectionEntity, SyncCursorEntity, TaskCommandEntity, TaskEntity } from "./entities";

/** An answer that Taskbay loses is a question that nobody was asked. So it stores what it gets, and where it cannot, it does not guess. */
onEachDatabase("an answer that did not get through", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const refused = (who: PersonActor, to: Target) => w.send(who, "yes, go ahead", to).then(() => undefined, (error: { kind?: string }) => error.kind);
  const lastSent = () => w.orm.em.fork().findOneOrFail(TaskCommandEntity, { id: { $ne: null } }, { orderBy: { createdAt: "desc" } });
  const direct = (contextId: string): JsonValue => ({ message: { messageId: randomUUID(), contextId, role: "ROLE_AGENT", parts: [{ text: "Noted" }] } });
  /** A message whose connection broke after it was sent. */
  const lose = async (who: PersonActor, to: Target) => { const command = await w.send(who, "delete everything", to); await w.run(new Error("broken")); expect((await w.command(command.id)).status).toBe("uncertain"); };

  it.each<[string, Record<string, unknown>]>([
    ["a conversation ID that is too long", { contextId: "c".repeat(513) }], ["a NUL character in the text", { text: "pay\0" }], ["half a character in the text", { text: "pay \ud800" }],
    ["a NUL character in a part", { parts: [{ data: { a: "\0" } }] }], ["half a character in the metadata", { config: { metadata: { a: "\udc00" } } }], ["a file that is not base64", { parts: [{ raw: "@@@" }] }],
    ["data nested too deeply", { parts: [{ data: JSON.parse(`${"[".repeat(5000)}${"]".repeat(5000)}`) }] }],
  ])("refuses a message with %s, whose answer could not be stored", async (_name, body) => {
    await expect(acceptCommand(w.alice, w.agentId, { text: "pay", ...body }, randomUUID(), w.options)).rejects.toMatchObject({ status: 400 });
  });

  it("refuses such text through AG-UI before the run starts", async () => {
    await expect(startAgUiRun(w.alice, w.agentId, { threadId: "ag", runId: "1", messages: [{ id: "m", role: "user", content: "pay\0" }] }, new AbortController().signal, w.options)).rejects.toMatchObject({ status: 400 });
  });

  const half = "\ud83d", long = "x".repeat(600);
  /** Too long for an index, and it does not compress. */
  const noise = Array.from({ length: 150 }, () => randomUUID()).join("");
  it.each<[string, string, JsonValue]>([
    ["a NUL character in the title", "nul", asking("nul", "Pay\0 it")], ["half a character in the text", "half", asking("half", `Pay ${half}`)],
    ["a long message ID", "message", asking("message", "Pay", { messageId: noise })], ["a long conversation ID", "context", asking("context", "Pay", { contextId: long })],
    ["a long task ID", storedId(`task-${long}`), asking(`task-${long}`, "Pay", { contextId: "ctx-long-task" })],
    ["a long artifact ID", "artifact", { task: { ...(asking("artifact", "Pay") as { task: object }).task, artifacts: [{ artifactId: noise, parts: [{ text: "a" }] }] } } as JsonValue],
    ["a damaged file", "file", { task: { ...(asking("file", "Pay") as { task: object }).task, artifacts: [{ artifactId: "a", parts: [{ raw: "@@@" }] }] } } as JsonValue],
  ])("stores an answer with %s, and the approval it asks for", async (_name, id, answer) => {
    const command = await w.send(w.alice, "start");
    await w.run(answer);
    expect((await w.command(command.id)).status).toBe("succeeded");
    const { remoteContextId } = await w.task(id);
    expect((await w.latest(id)).status).toBe("pending");
    expect(await refused(w.alice, { contextId: remoteContextId! })).toBe("approval_open");
    // The task is read again later, and the agent still says it the same way.
    await w.observe(answer);
    expect(await w.orm.em.fork().count(TaskEntity, { remoteTaskId: id })).toBe(1);
  });

  it("stores the task of a message whose title would end inside an emoji", async () => {
    const command = await w.send(w.alice, `${"a".repeat(499)}😀 and more`);
    await w.run(asking("emoji"));
    expect((await w.command(command.id)).status).toBe("succeeded");
    expect((await w.task("emoji")).title).toBe("a".repeat(499));
  });

  it("stores the answer to a message without a skill about a task that has one", async () => {
    await acceptCommand(w.alice, w.agentId, { text: "start", skillId: "public" }, randomUUID(), w.options); await w.run(working("skilled"));
    const command = await w.send(w.alice, "go on", { contextId: "ctx-skilled" });
    await w.run(asking("skilled"));
    expect((await w.command(command.id)).status).toBe("succeeded");
    expect(await refused(w.alice, { contextId: "ctx-skilled" })).toBe("approval_open");
  });

  it("keeps the sender of a lost first message from going on, until somebody else wrote there", async () => {
    await lose(w.alice, { contextId: "lost-first" });
    expect(await refused(w.alice, { contextId: "Lost-First " })).toBe("approval_unknown");
    // Somewhere else she can work on.
    expect(await refused(w.alice, { contextId: "another" })).toBeUndefined(); await w.run(working("another", "another"));
    await w.send(w.bob, "what is the state?", { contextId: "lost-first" }); await w.run(working("found-by-bob", "lost-first"));
    expect(await refused(w.alice, { contextId: "lost-first" })).toBeUndefined(); await w.run(working("found-by-bob", "lost-first"));
  });

  it("finds the conversation of a lost message whatever its ID is made of", async () => {
    for (const contextId of ["Ünï-\"quoted\"\\back", "tab\there \u0001\u007f\u2028", "😀 {Emoji}", "0F8FAD5B-D9CB-469F-A165-70867728950E"]) {
      await lose(w.alice, { contextId });
      expect(await refused(w.alice, { contextId: ` ${contextId}}` }), JSON.stringify(contextId)).toBe("approval_unknown");
    }
  });

  it("asks nothing of someone else, and nothing where people may review their own work", async () => {
    await lose(w.alice, { contextId: "lost-alone" });
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    expect(await refused(w.alice, { contextId: "lost-alone" })).toBeUndefined(); await w.run(new Error("broken"));
    await w.send(w.alice, "again", { contextId: "lost-alone" }); await w.run(working("alone", "lost-alone"));
  });

  it("sends a message that waited behind a lost one where people may review their own work", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    const [first, second] = [await w.send(w.alice, "a long question", { contextId: "alone-in-a-row" }), await w.send(w.alice, "and another", { contextId: "alone-in-a-row" })];
    // The worker does not know how the installation is set up. What was true when the message was accepted travels with it.
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny");
    await w.run(new Error("broken")); await w.run(working("alone-in-a-row", "alone-in-a-row"));
    expect([(await w.command(first.id)).status, (await w.command(second.id)).status]).toEqual(["uncertain", "succeeded"]);
  });

  it("lets the sender go on once the task of a lost first message is known, unless it asks for an approval", async () => {
    for (const [id, answer] of [["known", working("known")], ["asks", asking("asks")]] as const) { await lose(w.alice, { contextId: `ctx-${id}` }); await w.observe(answer, { origin: "discovered" }); }
    expect([await refused(w.alice, { contextId: "ctx-known" }), await refused(w.alice, { contextId: "ctx-asks" })]).toEqual([undefined, "approval_open"]);
    await w.run(working("known"));
  });

  /** The worker reads this task from the agent, now. `before` runs while the agent thinks about it. */
  const read = async (id: string, answer: JsonValue, before?: () => Promise<unknown>) => {
    const taskId = (await w.task(id)).id, cursors = () => w.orm.em.fork();
    await cursors().nativeUpdate(SyncCursorEntity, { resourceKey: { $ne: taskId } }, { status: "stopped" });
    await cursors().nativeUpdate(SyncCursorEntity, { taskId }, { status: "pending", availableAt: new Date() });
    await createReconciliationWorker({ ...w.options, gateway: { get: async () => { await before?.(); return answer; }, list: async () => { throw new Error("not asked"); } } }).runOne("reader", new AbortController().signal);
    await pause();
    return (await cursors().findOneOrFail(SyncCursorEntity, { taskId })).lastSyncedAt?.getTime();
  };

  it("lets the sender go on in a known task as soon as it was read again", async () => {
    await w.send(w.alice, "start"); await w.run(working("read-again"));
    await read("read-again", working("read-again")); await read("read-again", working("read-again"));
    await lose(w.alice, { taskId: "read-again" });
    const stored = (await w.task("read-again")).updatedAt;
    expect(await refused(w.alice, { taskId: "read-again" })).toBe("approval_unknown");
    // The agent says what it said before. That is an answer too: nothing was asked.
    await read("read-again", working("read-again")); expect((await w.task("read-again")).updatedAt).toEqual(stored);
    expect(await refused(w.alice, { taskId: "read-again" })).toBeUndefined(); await w.run(working("read-again"));
  });

  it("does not take it for an answer when the task changed here, or when it was read before the message was lost", async () => {
    await w.send(w.alice, "start"); await w.run(working("not-read"));
    const began = Date.now();
    const readAt = await read("not-read", working("not-read"), () => lose(w.alice, { taskId: "not-read" }));
    expect(readAt).toBeGreaterThanOrEqual(began); expect(readAt).toBeLessThan((await w.command((await lastSent()).id)).updatedAt.getTime());
    expect(await refused(w.alice, { taskId: "not-read" })).toBe("approval_unknown");
    // Nor when it was read while the message was on its way.
    await w.observe(working("not-read-2")); await w.send(w.alice, "delete everything", { taskId: "not-read-2" });
    await w.run(new Error("broken"), () => read("not-read-2", working("not-read-2")));
    expect(await refused(w.alice, { taskId: "not-read-2" })).toBe("approval_unknown");
    // An event that was on its way all the time.
    await w.observe({ statusUpdate: { taskId: "not-read", contextId: "ctx-not-read", status: { state: "TASK_STATE_WORKING", message: { messageId: "late", role: "ROLE_AGENT", parts: [{ text: "Still at it" }] } } } });
    expect(await refused(w.alice, { taskId: "not-read" })).toBe("approval_unknown");
    // A read that is thrown away, because the task changed meanwhile, with a question in it that is stored nowhere.
    expect(await read("not-read", asking("not-read"), () => w.observe(working("not-read", undefined, "TASK_STATE_SUBMITTED")))).toBe(readAt);
    expect(await refused(w.alice, { taskId: "not-read" })).toBe("approval_unknown");
    // A finished task asks for nothing any more.
    await w.observe(working("not-read", undefined, "TASK_STATE_COMPLETED"));
    expect(await refused(w.alice, { contextId: "ctx-not-read" })).toBeUndefined(); await w.run(working("not-read-next", "ctx-not-read"));
  });

  /** What the agent says about a task at a time of its own. */
  const at = (id: string, state: string, timestamp?: string, text?: string): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state: `TASK_STATE_${state}`, ...(timestamp ? { timestamp } : {}),
    ...(text ? { message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text }] } } : {}) } } });

  it("lets the sender go on after a read that is thrown away but says what is known already", async () => {
    // The agent gives milliseconds on the stream and whole seconds when it is asked, so what it is asked for looks older.
    await w.send(w.alice, "start"); await w.run(at("seconds", "WORKING", "2027-01-01T10:00:00.120Z"));
    await w.observe(at("seconds", "INPUT_REQUIRED", "2027-01-01T10:00:01.480Z", "Which region?"));
    await lose(w.alice, { taskId: "seconds" });
    // Another question may be news, and a state from before it is none.
    await read("seconds", at("seconds", "INPUT_REQUIRED", "2027-01-01T10:00:01Z", "Delete everything?")); expect(await refused(w.alice, { taskId: "seconds" })).toBe("approval_unknown");
    await read("seconds", at("seconds", "WORKING", "2027-01-01T10:00:00Z")); expect(await refused(w.alice, { taskId: "seconds" })).toBe("approval_unknown");
    await read("seconds", at("seconds", "INPUT_REQUIRED", "2027-01-01T10:00:01Z", "Which region?")); expect((await w.task("seconds")).remoteUpdatedAt).toEqual(new Date("2027-01-01T10:00:01.480Z"));
    expect(await refused(w.alice, { taskId: "seconds" })).toBeUndefined(); await w.run(at("seconds", "WORKING", "2027-01-01T10:00:02.700Z"));
    await lose(w.alice, { taskId: "seconds" });
    await read("seconds", at("seconds", "WORKING", "2027-01-01T10:00:02Z")); expect(await refused(w.alice, { taskId: "seconds" })).toBeUndefined(); await w.run(at("seconds", "WORKING", "2027-01-01T10:00:03.100Z"));
    await lose(w.alice, { taskId: "seconds" });
    // What arrives while the agent is read may be as new as the question that the read shows, or newer.
    await read("seconds", at("seconds", "INPUT_REQUIRED", "2027-01-01T10:00:05Z", "Delete everything?"), () => w.observe(at("seconds", "WORKING", "2027-01-01T10:00:05.480Z")));
    expect(await refused(w.alice, { taskId: "seconds" })).toBe("approval_unknown");
    await read("seconds", at("seconds", "INPUT_REQUIRED", "2027-01-01T10:00:05Z", "Delete everything?"), () => w.observe(at("seconds", "WORKING", "2027-01-01T10:00:06.480Z")));
    expect(await refused(w.alice, { taskId: "seconds" })).toBeUndefined(); await w.run(working("seconds"));
  });

  it("lets the sender go on in a task that changes during every read, unless the read shows a question that nobody stored", async () => {
    for (const [id, timed] of [["busy", false], ["busy-timed", true]] as const) {
      const now = (ago = 0) => timed ? new Date(Date.now() - ago).toISOString() : undefined;
      await w.send(w.alice, "start"); await w.run(at(id, "WORKING", now()));
      await lose(w.alice, { taskId: id });
      // The agent asks for an approval, and an event from before that is stored meanwhile.
      const question = at(id, "INPUT_REQUIRED", now(), "May I delete it?");
      await read(id, question, () => w.observe(at(id, "WORKING", now(60_000), "Still at it")));
      expect(await refused(w.alice, { taskId: id }), id).toBe("approval_unknown");
      // It works on, and says so all the time.
      await read(id, at(id, "WORKING", now(5_000), "1 of 3"), () => w.observe(at(id, "WORKING", now(), "2 of 3")));
      expect(await refused(w.alice, { taskId: id }), id).toBeUndefined(); await w.run(at(id, "WORKING", now()));
      // The question of the agent arrives while it is read, and the read is still from before.
      await lose(w.alice, { taskId: id });
      await read(id, at(id, "SUBMITTED", now(5_000)), () => w.observe(at(id, "INPUT_REQUIRED", now(), "Which region?")));
      expect(await refused(w.alice, { taskId: id }), id).toBeUndefined(); await w.run(working(id));
    }
  });

  it("knows the last read of a task by when it began", async () => {
    await w.send(w.alice, "start"); await w.run(working("last-read"));
    let during = 0;
    const readAt = await read("last-read", working("last-read", undefined, "TASK_STATE_COMPLETED"), async () => { during = Date.now(); await pause(20); });
    expect((await w.task("last-read")).state).toBe("TASK_STATE_COMPLETED"); expect(readAt).toBeLessThanOrEqual(during);
  });

  it("does not take the task of an earlier message for news about a lost one", async () => {
    await w.send(w.alice, "hello", { contextId: "two-in-a-row" }); const second = await w.send(w.alice, "delete everything", { contextId: "two-in-a-row" });
    await w.run(working("first-of-two", "two-in-a-row")); await w.run(new Error("broken"));
    expect((await w.command(second.id)).status).toBe("uncertain");
    expect(await refused(w.alice, { contextId: "two-in-a-row" })).toBe("approval_unknown");
  });

  it("does not take an old task that the sender tracks for news, but one that somebody or the worker found", async () => {
    const track = async (who: PersonActor, id: string, contextId: string, timestamp?: string) => {
      const event = { task: { id, contextId, status: { state: "TASK_STATE_WORKING", ...(timestamp ? { timestamp } : {}) } } };
      expect(await trackRemoteTask(who, w.agentId, { taskId: id }, { ...w.options, gateway: { get: async () => event, list: async () => ({ tasks: [], nextPageToken: "" }) } as unknown as RemoteTaskGateway })).toMatchObject({ created: true });
      await pause();
    };
    const wait = async (contextId: string) => { await lose(w.alice, { contextId }); return (await lastSent()).dispatchedAt!; };
    const goesOn = async (contextId: string) => { const kind = await refused(w.alice, { contextId }); if (!kind) await w.run(working(`on-${contextId}`, contextId)); return !kind; };
    const sent = await wait("old-task");
    // The agent says how old it is, whoever found it.
    await track(w.alice, "old-1", "old-task", "2026-01-01T00:00:00Z"); await track(w.bob, "old-2", "old-task", new Date(sent.getTime() - 1000).toISOString());
    // It does not say, and she chose the task herself.
    await track(w.alice, "old-3", "old-task");
    expect(await goesOn("old-task")).toBe(false);
    await track(w.bob, "new-1", "old-task"); expect(await goesOn("old-task")).toBe(true);
    // A task that the agent changed since is news, also when she found it and when the agent gives whole seconds.
    const whole = `${(await wait("new-task")).toISOString().slice(0, 19)}Z`;
    await track(w.alice, "new-2", "new-task", whole); expect(await goesOn("new-task")).toBe(true);
  });

  it("lets the sender go on once a task there shows the message, but not when the agent uses its ID", async () => {
    await w.send(w.bob, "start", { contextId: "ctx-shows" }); await w.run(working("shows"));
    await lose(w.alice, { contextId: "ctx-shows" }); const { messageId } = await lastSent();
    const showing = (role: string, id = messageId): JsonValue => ({ task: { id: "shows", contextId: "ctx-shows", history: [{ messageId: id, role, parts: [{ text: "delete everything" }] }], status: { state: "TASK_STATE_WORKING" } } });
    await w.observe(showing("ROLE_USER", randomUUID())); await w.observe(showing("ROLE_AGENT"));
    expect(await refused(w.alice, { contextId: "ctx-shows" })).toBe("approval_unknown");
    await w.observe(showing("ROLE_USER"));
    expect(await refused(w.alice, { contextId: "ctx-shows" })).toBeUndefined(); await w.run(working("shows"));
  });

  it("does not take a task for news that was finished before the message was sent, whatever it shows", async () => {
    await w.send(w.bob, "start", { contextId: "ctx-finished" }); await w.run(working("finished", "ctx-finished", "TASK_STATE_COMPLETED"));
    await lose(w.alice, { contextId: "ctx-finished" }); const { messageId, dispatchedAt } = await lastSent();
    // This agent returns the whole conversation with each task.
    const showing = (id: string, timestamp?: Date): JsonValue => ({ task: { id, contextId: "ctx-finished", history: [{ messageId, role: "ROLE_USER", parts: [{ text: "delete everything" }] }],
      status: { state: "TASK_STATE_COMPLETED", ...(timestamp ? { timestamp: timestamp.toISOString() } : {}) } } });
    await createTaskObserver({ organizationId: w.org, agentId: w.agentId, sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile", historyRefresh: true }, w.options)(showing("finished")); await pause();
    // One that is stored only now was finished before too, as the agent says.
    await w.observe(showing("finished-elsewhere", new Date(dispatchedAt!.getTime() - 60_000)), { origin: "discovered" });
    expect(await w.orm.em.fork().count(MessageProjectionEntity, { remoteMessageId: messageId })).toBe(2);
    expect(await refused(w.alice, { contextId: "ctx-finished" })).toBe("approval_unknown");
    // Her own one was finished later.
    await w.observe(showing("finished-hers", dispatchedAt!), { origin: "discovered" });
    expect(await refused(w.alice, { contextId: "ctx-finished" })).toBeUndefined(); await w.run(working("finished-next", "ctx-finished"));
    // So was one that was known before, and took the message. The agent may say when, in whole seconds, and finish within the second in which it got it.
    for (const [id, next, timed] of [["finished-next", "finished-again", false], ["finished-again", "finished-last", true]] as const) {
      await lose(w.bob, { contextId: "ctx-finished" }); const his = await lastSent(), timestamp = new Date(Math.floor(his.dispatchedAt!.getTime() / 1000) * 1000).toISOString();
      await w.observe({ task: { id, contextId: "ctx-finished", history: [{ messageId: his.messageId, role: "ROLE_USER", parts: [{ text: "delete everything" }] }], status: { state: "TASK_STATE_COMPLETED", ...(timed ? { timestamp } : {}) } } });
      expect(await refused(w.bob, { contextId: "ctx-finished" }), id).toBeUndefined(); await w.run(working(next, "ctx-finished"));
    }
  });

  it("finds a lost message to a task whose conversation became known only later, and none of a conversation with the number of the task", async () => {
    await w.send(w.bob, "start"); await w.run({ task: { id: "12", status: { state: "TASK_STATE_WORKING" } } });
    await lose(w.alice, { taskId: "12" }); expect(await refused(w.alice, { taskId: "12" })).toBe("approval_unknown");
    // This one only has the same number as the task.
    expect(await refused(w.alice, { contextId: "12" })).toBeUndefined(); await w.run(working("12-too", "12"));
    await w.observe({ statusUpdate: { taskId: "12", contextId: "ctx-late", status: { state: "TASK_STATE_WORKING" } } });
    for (const to of [{ taskId: "12" }, { contextId: "ctx-late" }, { config: { referenceTaskIds: ["12"] } }]) expect(await refused(w.alice, to)).toBe("approval_unknown");
    await w.observe({ task: { id: "13", contextId: "ctx-late", status: { state: "TASK_STATE_INPUT_REQUIRED" } } }); expect(await told(w.alice, "13")).toMatchObject({ readAgain: true });
    await read("12", working("12", "ctx-late")); expect(await refused(w.alice, { taskId: "12" })).toBeUndefined(); await w.run(working("12", "ctx-late"));
    await w.observe({ task: { id: "14", status: { state: "TASK_STATE_WORKING" } } }); await lose(w.alice, { contextId: "14" });
    expect(await refused(w.alice, { taskId: "14" })).toBeUndefined(); await w.run({ task: { id: "14", status: { state: "TASK_STATE_WORKING" } } });
  });

  it("does not hold somebody at one agent for an answer that another agent lost in a conversation with the same ID", async () => {
    const other = await new DatabaseAgentRegistry({ orm: w.orm, legacyFilePath: "absent", environmentUrls: () => [] }).as(w.admin).add("https://second.test/card");
    await createTaskObserver({ organizationId: w.org, agentId: other.id, sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile" }, w.options)(working("namesake", "ctx-namesake")); await w.observe(working("namesake-here", "ctx-namesake"));
    for (const to of [{ taskId: "namesake" }, { contextId: "ctx-namesake" }]) {
      vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow"); await acceptCommand(w.admin, other.id, { text: "delete everything", ...to }, randomUUID(), w.options); await w.run(new Error("broken")); expect((await lastSent()).status).toBe("uncertain");
    }
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny");
    await expect(acceptCommand(w.admin, other.id, { text: "go on", contextId: "ctx-namesake" }, randomUUID(), w.options)).rejects.toMatchObject({ kind: "approval_unknown" });
    expect(await refused(w.admin, { contextId: "ctx-namesake" })).toBeUndefined(); await w.run(working("namesake-here", "ctx-namesake"));
  });

  it("looks up the tasks of a conversation by the agent and the ID alone", async () => {
    // With the organization beside them a database without statistics takes another index, and reads every task of the agent.
    const em = w.orm.em.fork(), execute = vi.spyOn(em.getConnection(), "execute");
    await new DatabaseApprovalGate(em).unconfirmed(w.org, w.agentId, { taskId: null, contextId: "ctx-planned", referenceTaskIds: [] }, w.alice.userId);
    const sql = String(execute.mock.calls.at(-1)![0]); execute.mockRestore();
    expect([...sql.matchAll(/from tasks \w (?:join .*? )?where (.*?) and nullif\(/g)].map(([, condition]) => condition)).toEqual(["n.agent_id = p.agent_id", "t.agent_id = l.agent_id"]);
  });

  it("lets the sender go on once somebody else got an answer there, but not for an earlier one or one of her own", async () => {
    await w.send(w.bob, "hello", { contextId: "ctx-others" }); await w.run(working("others"));
    await lose(w.alice, { contextId: "ctx-others" });
    expect(await refused(w.alice, { contextId: "ctx-others" })).toBe("approval_unknown");
    // She wrote there while the installation let people review their own work.
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    await w.send(w.alice, "hello?", { contextId: "ctx-others" }); await w.run(direct("ctx-others"));
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny");
    expect(await refused(w.alice, { contextId: "ctx-others" })).toBe("approval_unknown");
    // His message counts once it was answered.
    await w.send(w.bob, "what is the state?", { taskId: "others" }); expect(await refused(w.alice, { contextId: "ctx-others" })).toBe("approval_unknown");
    await w.run(direct("ctx-others"));
    expect(await refused(w.alice, { contextId: "ctx-others" })).toBeUndefined(); await w.run(direct("ctx-others"));
  });

  it("holds a message that already waited when the answer to the one before it was lost", async () => {
    const first = await w.send(w.alice, "delete everything", { contextId: "in-a-row" });
    const second = await w.send(w.alice, "yes", { contextId: "in-a-row" });
    const others = await w.send(w.bob, "hello", { contextId: "in-a-row" });
    await w.run(new Error("broken")); await w.run(saying("never")); await w.run(working("in-a-row", "in-a-row"));
    expect([(await w.command(first.id)).status, (await w.command(second.id)).errorKind, (await w.command(others.id)).status]).toEqual(["uncertain", "approval_unknown", "succeeded"]);
  });

  /** What she is told where she wants to send: the error, the conversation on screen and her inbox. They must agree. */
  const told = async (who: PersonActor, id: string) => {
    const { id: localId, remoteContextId } = await w.task(id);
    const error = await w.send(who, "yes, go ahead", { contextId: remoteContextId! }).then(() => { throw new Error("It was accepted."); }, (error: { message: string; details: unknown }) => error);
    const { block } = (await readConversationApprovals(who, localId, w.options))!;
    expect(error.details).toEqual(block);
    const item = (await readInbox(who, { kind: "task", view: "needs-input", limit: 100 }, w.options)).items.find((item) => item.id === localId)!;
    expect([item.blocked, item.readAgain]).toEqual([block!.kind, block!.readAgain]);
    return { message: error.message, readAgain: block!.readAgain };
  };
  const LATER = "Look again in a minute, ask someone else to look, or start a new conversation.", HELP = "Start a new conversation, or ask someone else who can work with the agent to write here.";
  const waiting = (id: string, contextId = `ctx-${id}`) => working(id, contextId, "TASK_STATE_INPUT_REQUIRED");
  const cursorOf = async (id: string, status: "pending" | "stopped") => w.orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: (await w.task(id)).id }, { status });

  it("says to look again only while the task that the lost message named is read again, and otherwise what helps", async () => {
    await w.observe(waiting("looks")); await cursorOf("looks", "pending");
    await lose(w.alice, { taskId: "looks" });
    expect(await told(w.alice, "looks")).toEqual({ readAgain: true, message: expect.stringContaining(LATER) });
    // Nothing reads the task any more.
    await cursorOf("looks", "stopped");
    expect(await told(w.alice, "looks")).toEqual({ readAgain: false, message: expect.stringContaining(HELP) });
    // The message named no task, so there is nothing to read.
    await w.observe(waiting("helps")); await cursorOf("helps", "pending");
    await lose(w.alice, { contextId: "ctx-helps" });
    const { message } = await told(w.alice, "helps");
    expect(message).toContain(HELP); expect(message).not.toContain("minute");
    // And that is what helps.
    await w.send(w.bob, "what is the state?", { contextId: "ctx-helps" }); await w.run(waiting("helps"));
    expect(await refused(w.alice, { contextId: "ctx-helps" })).toBeUndefined(); await w.run(waiting("helps"));
  });

  it("reads the unfinished tasks of an agent again that was away, and says so", async () => {
    await w.observe(waiting("away")); await w.observe(working("away-finished", undefined, "TASK_STATE_COMPLETED"));
    const registry = new DatabaseAgentRegistry({ orm: w.orm, legacyFilePath: "absent", environmentUrls: () => [] }).as(w.admin);
    const states = async () => Promise.all(["away", "away-finished"].map(async (id) => (await w.orm.em.fork().findOneOrFail(SyncCursorEntity, { taskId: (await w.task(id)).id })).status));
    const list = async () => (await w.orm.em.fork().findOneOrFail(SyncCursorEntity, { agentId: w.agentId, tenant: "", resourceKey: "" })).status;
    await registry.remove(w.agentId);
    await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { status: "pending" }, { availableAt: new Date(0) });
    const away = createReconciliationWorker({ ...w.options, gateway: { get: async () => { throw new Error("not asked"); }, list: async () => { throw new Error("not asked"); } } });
    while (await away.runOne("reader", new AbortController().signal)) { /* every cursor that is due */ }
    expect([...await states(), await list()]).toEqual(["stopped", "stopped", "stopped"]);
    await registry.add("https://agent.test/card");
    expect([...await states(), await list()]).toEqual(["pending", "stopped", "pending"]);
    await lose(w.alice, { taskId: "away" }); expect((await told(w.alice, "away")).readAgain).toBe(true);
    // The same once the task reports something, for an agent that came back before this was so.
    for (const id of ["away", "away-finished"]) await cursorOf(id, "stopped");
    expect((await told(w.alice, "away")).readAgain).toBe(false);
    await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { resourceKey: "" }, { status: "stopped" });
    await w.observe(waiting("away")); await w.observe(working("away-finished", undefined, "TASK_STATE_COMPLETED"));
    expect([...await states(), await list()]).toEqual(["pending", "stopped", "pending"]); expect((await told(w.alice, "away")).readAgain).toBe(true);
    await read("away", waiting("away")); expect(await refused(w.alice, { taskId: "away" })).toBeUndefined(); await w.run(waiting("away"));
  });

  it("says what helps when one of several lost messages named no task", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    await w.observe(waiting("several")); await cursorOf("several", "pending");
    await lose(w.alice, { contextId: "ctx-several" }); await lose(w.alice, { taskId: "several" });
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny");
    expect(await told(w.alice, "several")).toEqual({ readAgain: false, message: expect.stringContaining(HELP) });
    // The same when they were lost in two conversations, and she writes in one about the other.
    await w.observe(waiting("about")); await cursorOf("about", "pending"); await lose(w.alice, { taskId: "about" });
    expect((await told(w.alice, "about")).readAgain).toBe(true);
    await expect(w.send(w.alice, "go on", { taskId: "about", config: { referenceTaskIds: ["several"] } })).rejects.toMatchObject({ kind: "approval_unknown", details: { readAgain: false } });
  });

  it("says the same to the sender of a message that waited behind the lost one", async () => {
    await w.observe(working("behind")); await cursorOf("behind", "pending");
    for (const [to, readAgain, advice] of [[{ taskId: "behind" }, true, LATER], [{ contextId: "behind-nothing" }, false, HELP]] as const) {
      await w.send(w.alice, "delete everything", to); const second = await w.send(w.alice, "yes", to);
      await w.run(new Error("broken")); await w.run(saying("never"));
      await expect(waitForCommand(w.alice, second.id, undefined, w.orm)).rejects.toMatchObject({ status: 409, kind: "approval_unknown", details: { readAgain },
        message: `Not sent: Taskbay did not get the agent's answer to your message before this one, so it cannot tell whether the agent asked for an approval. ${advice}` });
    }
  });

  it("says it to an AG-UI client too, before a run and in one whose message was held", async () => {
    const start = (runId: string) => startAgUiRun(w.alice, w.agentId, { threadId: "ag-ui-lost", runId, messages: [{ id: randomUUID(), role: "user", content: "go on" }] }, new AbortController().signal, w.options);
    await start("1"); await pause();
    const run = (await start("2")).getReader();
    await w.run(new Error("broken")); await w.run(saying("never"));
    let text = ""; for (let next = await run.read(); !next.done; next = await run.read()) text += new TextDecoder().decode(next.value);
    expect(text).toContain('"code":"approval_unknown"'); expect(text).toContain(HELP);
    await expect(start("3")).rejects.toMatchObject({ kind: "approval_unknown", message: expect.stringContaining(HELP), details: { readAgain: false } });
  });
});
