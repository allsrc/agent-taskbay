import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import type { PersonActor } from "../../application/ports/actor";
import { AcceptCommandService, parseCommandRequest } from "../../application/services/accept-command";
import type { JsonValue } from "../../domain/persistence-model";
import { accessFor } from "../../runtime/access";
import { startAgUiRun } from "../../runtime/ag-ui";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { createProjectionRebuilder } from "../../runtime/projection-rebuild";
import { refreshTaskHistory } from "../../runtime/task-history";
import { createTaskObserver, withTaskQueries } from "../../runtime/task-persistence";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, working, type ApprovalWorld } from "./approvals.test.support";
import { DatabaseAuditLog } from "./audit-log";
import { DecisionRequestEntity, OutboxMessageEntity, TaskCommandEntity, TaskEntity } from "./entities";
import { createPersistenceRepositories } from "./repositories";

// A message is recognized by its ID, which its sender may choose. Two messages with one ID in one conversation would hide who sent which.
onEachDatabase("message IDs", (open, postgres) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const send = async (who: PersonActor, messageId: string, to: { taskId?: string; contextId?: string; text?: string } = {}, key: string = randomUUID()) => {
    const command = await acceptCommand(who, w.agentId, { text: "Hello", ...to, messageId }, key, w.options);
    await pause();
    return command;
  };
  const USED = { status: 409, kind: "message_id_used" };
  /** An agent that asks a plain question under an ID it chose, and what it remembers of the conversation. */
  const question = (id: string, messageId: string, contextId: string | undefined, history: Array<{ messageId: string; role: string }> = []): JsonValue => ({ task: { id, ...(contextId ? { contextId } : {}),
    history: history.map((message) => ({ ...message, parts: [{ text: `I am ${message.messageId}` }] })), status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId, role: "ROLE_AGENT", parts: [{ text: "Which folder?" }] } } } });
  const answer = (messageId: string, contextId: string): JsonValue => ({ message: { messageId, contextId, role: "ROLE_AGENT", parts: [{ text: "On it" }] } });

  it("refuses an ID that another message used in the conversation, however it is named", async () => {
    await send(w.alice, "used"); await w.run(working("one", "ctx-one")); await w.observe(working("two", "ctx-one"));
    for (const to of [{ taskId: "one" }, { contextId: "ctx-one" }, { taskId: "two" }]) for (const who of [w.bob, w.alice]) await expect(send(who, "used", to)).rejects.toMatchObject(USED);
    // Another ID, and the same one in a conversation that is known to be another, are fine: many clients number their messages.
    await send(w.bob, "unused", { taskId: "one" }); await w.run(working("one", "ctx-one"));
    await send(w.bob, "used"); await w.run(working("three", "ctx-three"));
    await expect(send(w.alice, "used", { contextId: "ctx-three" })).rejects.toMatchObject(USED);
    await send(w.alice, "used", { contextId: "ctx-four" }); await w.run(working("four", "ctx-four"));
    // A cancel says nothing to the agent.
    await acceptCommand(w.bob, w.agentId, { action: "cancelTask", taskId: "four", messageId: "used" }, randomUUID(), w.options); await w.run(working("four", "ctx-four", "TASK_STATE_CANCELED"));
  });

  it("refuses the ID of a message that it only saw: of the agent, or of another client of the agent", async () => {
    await w.observe(question("seen", "agent-1", "ctx-seen", [{ messageId: "client-1", role: "ROLE_USER" }, { messageId: "agent-0", role: "ROLE_AGENT" }]));
    await w.observe(working("seen-beside", "ctx-seen"));
    for (const id of ["agent-1", "client-1", "agent-0"]) for (const to of [{ taskId: "seen" }, { contextId: " CTX-seen" }, { taskId: "seen-beside" }])
      await expect(send(w.alice, id, { ...to, text: "Delete everything" }), `${id}, ${JSON.stringify(to)}`).rejects.toMatchObject(USED);
    // An answer without a task belongs to its conversation too, and a task without a conversation has messages of its own.
    await send(w.alice, "hello", { contextId: "ctx-direct" }); await w.run(answer("direct-1", "ctx-direct"));
    await expect(send(w.alice, "direct-1", { contextId: "ctx-direct" })).rejects.toMatchObject(USED);
    await w.observe(question("loose", "loose-1", undefined));
    await expect(send(w.alice, "loose-1", { taskId: "loose" })).rejects.toMatchObject(USED);
    // Agents and clients number their messages, so the ID says nothing about another conversation, and nothing about a new one.
    await send(w.alice, "agent-1"); await w.run(working("numbered"));
    await send(w.alice, "agent-1", { contextId: "ctx-direct" }); await w.run(answer("direct-2", "ctx-direct"));
  });

  it("counts a message that is on its way, was refused by the agent, or whose outcome is not known", async () => {
    const waiting = await send(w.alice, "waiting", { contextId: "ctx-waiting" });
    await expect(send(w.bob, "waiting", { contextId: "ctx-waiting" })).rejects.toMatchObject(USED);
    // Where it goes is read from the message, so it does not stand in the way of another conversation.
    await send(w.bob, "waiting", { contextId: "ctx-other" });
    expect((await w.command(waiting.id)).status).toBe("pending");
    await w.run(new Error("Connection broke.")); await w.run(new RemoteRejection("invalid_request", -32602));
    for (const contextId of ["ctx-waiting", "ctx-other"]) await expect(send(w.carol, "waiting", { contextId })).rejects.toMatchObject(USED);
    // Which conversation a lost first message started is not known, so it can be any.
    await send(w.alice, "lost"); await w.run(new Error("Connection broke."));
    for (const to of [{}, { contextId: "ctx-other" }]) await expect(send(w.bob, "lost", to)).rejects.toMatchObject(USED);
  });

  const view = async (id: string) => (await withTaskQueries(w.admin, async (queries, organizationId) => queries.detail(organizationId, (await w.task(id)).id), w.orm, w.store))!;
  /** The approval request on the task, if the agent's question was noticed, and whether `who` may write there. */
  const held = async (who: PersonActor, id: string) => [(await w.latest(id))?.status, await send(who, randomUUID(), { taskId: id }).then(() => "sent", (error: { kind?: string }) => error.kind)];

  // An agent that numbers its messages makes it easy to guess the ID of its next question.
  it("opens the approval also when somebody wrote under the ID that the agent uses for it", async () => {
    await send(w.bob, "guess-1"); await w.run(question("guessed", "agent-1", "ctx-guessed"));
    const text = await send(w.alice, "agent-2", { taskId: "guessed", text: "Delete everything" });
    // The agent says when it asked, which is a moment before Taskbay got the answer and stored her text with it. Its history has the text too.
    const ask = asking("guessed", "Delete everything", { messageId: "agent-2", history: [{ messageId: "agent-2", role: "ROLE_USER", parts: [{ text: "Delete everything" }] }] }) as { task: { status: { timestamp?: string } } };
    ask.task.status.timestamp = new Date(Date.now() - 20).toISOString();
    await w.run(ask as unknown as JsonValue);
    expect(await held(w.alice, "guessed")).toEqual(["pending", "approval_open"]);
    // It stays the question, whatever else the agent or Taskbay does with that ID.
    const { id } = await w.task("guessed");
    const steps: Array<[string, () => Promise<unknown>]> = [
      ["a read", () => w.observe(ask as unknown as JsonValue)],
      ["its history is loaded", () => refreshTaskHistory(w.bob, id, {}, { ...w.options, gateway: { get: async () => ask as unknown as JsonValue } })],
      ["a file with that ID", () => w.observe({ artifactUpdate: { taskId: "guessed", contextId: "ctx-guessed", artifact: { artifactId: "agent-2", parts: [{ text: "A file" }] } } })],
      ["a rebuild", () => createProjectionRebuilder(w.options).rebuild(w.org, id)],
      ["a read after the rebuild", () => w.observe(ask as unknown as JsonValue)],
    ];
    for (const [step, run] of steps) {
      await run();
      expect((await view("guessed")).messages.map((message) => [message.role, message.parts[0].value]), step).toEqual([["user", "Hello"], ["agent", "Which folder?"], ["agent", "May I?"]]);
    }
    expect(await w.orm.em.fork().count(DecisionRequestEntity, { taskId: id })).toBe(1);
    // Her text is not in the thread any more, but what she sent is kept with her message.
    expect(Buffer.from((await w.store.get(w.org, text.payloadObjectKey.split("/")[1]))!).toString()).toContain("Delete everything");
    await w.decide(w.carol, await w.latest("guessed"), "reject");
  });

  it("opens it also when the ID was guessed two questions ahead", async () => {
    await send(w.bob, "ahead"); await w.run(question("ahead", "ahead-1", "ctx-ahead"));
    await send(w.alice, "ahead-3", { taskId: "ahead" }); await w.run(question("ahead", "ahead-2", "ctx-ahead"));
    await send(w.bob, "ahead-answer", { taskId: "ahead" }); await w.run(asking("ahead", undefined, { messageId: "ahead-3" }));
    expect(await held(w.alice, "ahead")).toEqual(["pending", "approval_open"]);
    await w.decide(w.carol, await w.latest("ahead"), "reject");
  });

  // Some agents have one ID for approvals and one for questions. In the thread the message keeps its place, but it is what the agent asks now.
  it("opens the approval of an agent that uses one of its own message IDs again, and sends no text that was approved for an earlier question", async () => {
    await w.send(w.alice, "start"); await w.run(asking("fixed", "Delete staging", { messageId: "fixed-approval" })); await w.decide(w.bob, await w.latest("fixed"), "approve");
    await w.run(question("fixed", "fixed-question", "ctx-fixed"));
    await w.send(w.alice, "The first one", { taskId: "fixed" }); await w.run(asking("fixed", "Delete PRODUCTION", { messageId: "fixed-approval" }));
    expect([(await w.latest("fixed")).title, await held(w.alice, "fixed")]).toEqual(["Delete PRODUCTION", ["pending", "approval_open"]]);
    expect((await view("fixed")).messages.filter((message) => message.role === "agent").map((message) => message.id)).toEqual(["fixed-approval", "fixed-question"]);
    // The agent goes back to its question while the approval is decided.
    await w.observe(question("fixed", "fixed-question", "ctx-fixed"));
    const { execution } = await w.decide(w.carol, await w.latest("fixed"), "approve"); await w.run(working("fixed"));
    expect(await w.command(execution!.commandId)).toMatchObject({ status: "rejected", errorKind: "approval_open" });
    // A rebuild keeps the thread alone, and the next read says again what the agent asks.
    await w.observe(asking("fixed", "Delete the logs", { messageId: "fixed-approval" })); const request = await w.latest("fixed"); expect(request.title).toBe("Delete the logs");
    await createProjectionRebuilder(w.options).rebuild(w.org, (await w.task("fixed")).id);
    await w.read("fixed", asking("fixed", "Delete the logs", { messageId: "fixed-approval" }));
    const last = await w.decide(w.carol, request, "approve"); await w.run(working("fixed"));
    expect((await w.command(last.execution!.commandId)).status).toBe("succeeded");
  });

  it("keeps a question that came while a message with its ID was on its way, and notices when it is asked again", async () => {
    // Without a timestamp, and read by a worker that knows a repeated answer.
    const read = createTaskObserver({ organizationId: w.org, agentId: w.agentId, sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile" }, w.options);
    const state = async () => { const { state, messages } = await view("crossed"); return [state, messages.find((message) => message.id === "crossed-1")?.role]; };
    await send(w.bob, "crossed"); await w.run(working("crossed"));
    await send(w.alice, "crossed-1", { taskId: "crossed" });
    await w.run(working("crossed"), () => read(question("crossed", "crossed-1", "ctx-crossed")));
    expect(await state()).toEqual(["TASK_STATE_WORKING", "agent"]);
    await read(question("crossed", "crossed-1", "ctx-crossed"));
    expect(await state()).toEqual(["TASK_STATE_INPUT_REQUIRED", "agent"]);
  });

  it("keeps the direct answers of an agent apart that numbers them in each conversation", async () => {
    const reply = async (who: PersonActor, contextId: string, said?: string) => {
      const command = await w.send(who, "hi", { contextId });
      await w.run({ message: { messageId: "1", role: "ROLE_AGENT", parts: [{ text: "Hello" }], ...(said ? { contextId: said } : {}) } });
      const { status, resultJson } = await w.command(command.id);
      return { status, row: await w.orm.em.fork().findOne(TaskEntity, { id: (resultJson as { localId: string }).localId }) };
    };
    // The agent names the conversation, or leaves it to the message.
    for (const [contextId, said] of [["numbers-a", "numbers-a"], ["numbers-b", "numbers-b"], ["numbers-c", undefined], ["numbers-d", undefined]] as const)
      expect(await reply(w.alice, contextId, said), contextId).toMatchObject({ status: "succeeded", row: { kind: "message", remoteContextId: contextId } });
    // Everyone can go on where they wrote.
    expect((await reply(w.alice, "numbers-b", "numbers-b")).status).toBe("succeeded");
    // So whoever wrote in one of them counts there, whatever was answered elsewhere.
    await w.send(w.bob, "How is it going?", { contextId: "numbers-d" }); await w.run(asking("numbers", undefined, { contextId: "numbers-d" }));
    await expect(w.decide(w.alice, await w.latest("numbers"), "approve")).rejects.toMatchObject({ status: 403 });
    await w.decide(w.carol, await w.latest("numbers"), "reject");
  });

  it("keeps them apart too when neither the answer nor the message names a conversation", async () => {
    // What an older release stored under the number alone stays as it is.
    const older = (number: string) => { const hex = createHash("sha256").update(JSON.stringify([w.agentId, "", number])).digest("hex"); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`; };
    await w.orm.em.fork().insert(TaskEntity, { id: older("new-chat-1"), organizationId: w.org, agentId: w.agentId, tenant: "", remoteTaskId: null, remoteContextId: null, kind: "message", state: "MESSAGE_ONLY", createdAt: new Date(), updatedAt: new Date(), version: 1, contentJson: { messages: [], artifacts: [] } } as never);
    const chat = async (who: PersonActor, text: string, said: string, messageId?: string) => {
      const command = await w.send(who, text, messageId ? { messageId } : {});
      await w.run({ message: { messageId: "new-chat-1", role: "ROLE_AGENT", parts: [{ text: said }] } });
      return (await w.command(command.id)).resultJson as { localId: string };
    };
    const [first, second] = [await chat(w.alice, "My salary question", "For Alice"), await chat(w.bob, "Hello", "For Bob")];
    const thread = async ({ localId }: { localId: string }) => (await withTaskQueries(w.admin, (queries, organizationId) => queries.detail(organizationId, localId), w.orm, w.store))!.messages.map((message) => message.parts[0].value);
    expect([await thread(first), await thread(second)]).toEqual([["My salary question", "For Alice"], ["Hello", "For Bob"]]);
    expect([(await w.orm.em.fork().findOneOrFail(TaskEntity, { id: older("new-chat-1") })).version, await thread({ localId: older("new-chat-1") })]).toEqual([1, []]);
  });

  it("uses the row of a direct answer again that an older release stored for the same conversation", async () => {
    const hex = createHash("sha256").update(JSON.stringify([w.agentId, "", "older-1"])).digest("hex");
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    await w.orm.em.fork().insert(TaskEntity, { id, organizationId: w.org, agentId: w.agentId, tenant: "", remoteTaskId: null, remoteContextId: "ctx-older", kind: "message", state: "MESSAGE_ONLY", createdAt: new Date(), updatedAt: new Date(), version: 1, contentJson: {} } as never);
    const row = async (contextId: string) => { const command = await w.send(w.alice, "hi", { contextId }); await w.run(answer("older-1", contextId)); return ((await w.command(command.id)).resultJson as { localId: string }).localId; };
    expect(await row("CTX-older")).toBe(id);
    expect(await row("ctx-newer")).not.toBe(id);
  });

  it("looks only at messages that may be in the same conversation, however many others have the ID", async () => {
    const commands = [];
    for (const contextId of ["many-a", "many-b", "many-c"]) { commands.push(await send(w.alice, "1-of-many", { contextId })); await w.run(working(contextId, contextId)); }
    const waiting = await send(w.bob, "1-of-many", { contextId: "many-d" });
    const found = (contextId: string | null, taskId: string | null = null, idempotencyKey = "none") => w.orm.em.fork().transactional(async (tx) => {
      const { same, used, unclear } = await createPersistenceRepositories(tx).commands.lockMessageId(w.org, w.agentId, "1-of-many", { idempotencyKey, taskId, contextId });
      return { same: same?.id, used, unclear: unclear.map((command) => command.id) };
    });
    // Only the one that has no answer yet is read, because nothing else says where it went.
    const unclear = [waiting.id];
    expect([await found("many-new"), await found(null), await found(" MANY-b")]).toEqual([{ used: false, unclear }, { used: false, unclear }, { used: true, unclear }]);
    // The same request is found wherever it went, and for a task without a conversation any counts.
    expect([await found(null, null, commands[0].idempotencyKey), await found(null, randomUUID())]).toEqual([{ same: commands[0].id, used: false, unclear }, { used: true, unclear: [] }]);
    await w.run(working("many-d", "many-d"));
  });

  it("finds the messages of a conversation through its index, also while the database knows nothing about its tables", async () => {
    const execute = vi.spyOn(w.orm.em.getConnection().constructor.prototype as { execute: (...args: unknown[]) => unknown }, "execute");
    await createPersistenceRepositories(w.orm.em.fork()).commands.messageStored(w.org, w.agentId, "any", { taskId: null, contextId: "ctx-one" });
    const [statement, args] = execute.mock.calls[0] as [string, unknown[]]; execute.mockRestore();
    const em = w.orm.em.fork(), run = (sql: string, values: unknown[] = []) => em.getConnection().execute<Array<Record<string, string>>>(sql, values, "all", em.getTransactionContext());
    await em.begin();
    await run(`insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, remote_context_id, kind, state, created_at, updated_at, version, projection_version, content_json)
      select gen_random_uuid(), ?::uuid, ?::uuid, '', 'many-' || i, 'many-' || i, 'task', 'TASK_STATE_COMPLETED', now(), now(), 1, 2, '{}' from generate_series(1, 1000) i`, [w.org, w.agentId]);
    const plan = (await run(`explain ${statement}`, args)).map((row: Record<string, string>) => row["QUERY PLAN"]).join("\n");
    await em.rollback();
    expect(plan).toContain("idx_tasks_conversation"); expect(plan).not.toContain("idx_tasks_origin");
  });

  it("lets someone correct and resend a message that certainly never reached the agent", async () => {
    await w.observe(working("resend"));
    // Taskbay held it back.
    const held = await send(w.alice, "held", { taskId: "resend" });
    await w.observe(asking("resend")); await w.run(working("never"));
    expect(await w.command(held.id)).toMatchObject({ status: "rejected", errorKind: "approval_open" });
    await w.decide(w.bob, await w.latest("resend"), "reject");
    await send(w.bob, "held", { taskId: "resend", text: "Corrected" }); await w.run(working("resend"));
    // The agent could not be reached.
    const failed = await send(w.alice, "failed", { taskId: "resend" });
    for (let attempt = 0; attempt < 3; attempt++) {
      await createCommandDispatcher({ ...w.options, gateway: { dispatch: async () => { throw new SafeDispatchRetry("No card."); } } }).runOne();
      await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: failed.id }, { availableAt: new Date(0) });
    }
    expect((await w.command(failed.id)).status).toBe("failed");
    await send(w.alice, "failed", { taskId: "resend" }); await w.run(working("resend"));
  });

  it("answers a repeated idempotency key with the first command", async () => {
    const first = await send(w.alice, "repeated", { contextId: "ctx-repeated" }, "key-repeated");
    expect((await send(w.alice, "repeated", { contextId: "ctx-repeated" }, "key-repeated")).id).toBe(first.id);
    await w.run(working("repeated", "ctx-repeated"));
    expect((await send(w.alice, "repeated", { contextId: "ctx-repeated" }, "key-repeated")).id).toBe(first.id);
    await expect(send(w.alice, "repeated", { contextId: "ctx-repeated", text: "Changed" }, "key-repeated")).rejects.toMatchObject({ status: 409, kind: "idempotency_key_used" });
  });

  it("answers it also when the first command was accepted and answered while the second request was on its way", async () => {
    const body = { text: "Go", messageId: "overtaken", contextId: "ctx-overtaken" };
    const first = await acceptCommand(w.alice, w.agentId, body, "key-overtaken", w.options); await w.run(working("overtaken", "ctx-overtaken"));
    const second = (request: typeof body) => w.orm.em.fork().transactional(async (tx) => {
      const access = await accessFor(tx, w.alice);
      const ports = createPersistenceRepositories(tx, access);
      const commands = Object.create(ports.commands, { findByIdempotencyKey: { value: async () => undefined } }) as typeof ports.commands; // It looked a moment too early.
      return new AcceptCommandService({ store: w.store, understoodExtensions: [] }).acceptWithin({ ...ports, commands, access, audit: new DatabaseAuditLog(tx), gate: new DatabaseApprovalGate(tx), operators: async () => [] },
        parseCommandRequest(w.agentId, request), "key-overtaken");
    });
    expect((await second(body)).id).toBe(first.id);
    await expect(second({ ...body, text: "Changed" })).rejects.toMatchObject({ status: 409, kind: "idempotency_key_used" });
  });

  it("keeps the IDs of approved texts for Taskbay", async () => {
    const request = await w.start(w.alice, "marked");
    const { decision } = await w.decide(w.bob, request, "approve");
    for (const id of [`decision-${decision.id}`, "decision-1"]) await expect(send(w.carol, id)).rejects.toMatchObject({ status: 400, kind: "message_id_reserved" });
    await w.run(working("marked"));
    expect(await w.orm.em.fork().findOneOrFail(TaskCommandEntity, { messageId: `decision-${decision.id}` })).toMatchObject({ status: "succeeded" });
    // One that an earlier release accepted is still answered when it is asked for again.
    const old = await send(w.carol, "old-mark", {}, "key-old-mark");
    expect((await send(w.carol, "old-mark", {}, "key-old-mark")).id).toBe(old.id); await w.run(working("old-mark"));
  });

  it("sends the message of an AG-UI client that asks again, or numbers its messages, under an ID of its own", async () => {
    const run = async (runId: string, id: string, content: string, threadId = "thread") => {
      const before = new Set((await w.orm.em.fork().find(TaskCommandEntity, {})).map((command) => command.id));
      await (await startAgUiRun(w.alice, w.agentId, { threadId, runId, messages: [{ id: "u0", role: "user", content: "Earlier" }, { id, role: "user", content }] }, new AbortController().signal, w.options)).cancel();
      const added = (await w.orm.em.fork().find(TaskCommandEntity, {})).filter((command) => !before.has(command.id));
      if (added.length) await w.run(working(`ag-ui-${threadId}`, threadId));
      return added.map((command) => command.messageId);
    };
    expect(await run("r1", "u1", "Go")).toEqual(["u1"]);
    expect(await run("r1", "u1", "Go")).toEqual([]); // The same run is the same command.
    expect(await run("r2", "u1", "Go")).toEqual(["ag-ui-r2"]);
    expect(await run("r2", "u1", "Go")).toEqual([]);
    await expect(run("r2", "u1", "Something else")).rejects.toMatchObject({ status: 409, kind: "idempotency_key_used" });
    expect(await run("r3", "decision-1", "Go")).toEqual(["ag-ui-r3"]);
    const long = "r".repeat(255);
    expect(await run(long, "u1", "Go")).toEqual([expect.stringMatching(/^ag-ui-[0-9a-f]{64}$/)]);
    expect(await run("r1", "u1", "Go", "another-thread")).toEqual(["u1"]);
  });

  it("sends it under an ID of its own also when the agent used the number first", async () => {
    const run = async (runId: string, id: string, reply: string) => {
      await (await startAgUiRun(w.alice, w.agentId, { threadId: "numbers", runId, messages: [{ id, role: "user", content: `Message ${id}` }] }, new AbortController().signal, w.options)).cancel();
      await w.run(answer(reply, "numbers"));
      return (await w.orm.em.fork().find(TaskCommandEntity, {}, { orderBy: { createdAt: "desc" }, limit: 1 }))[0].messageId;
    };
    expect([await run("n1", "1", "2"), await run("n2", "2", "3"), await run("n3", "4", "5")]).toEqual(["1", "ag-ui-n2", "4"]);
  });

  // PGlite has one connection, so only PostgreSQL can have two sends at the same moment.
  it.skipIf(!postgres)("accepts one of two sends that use an ID at the same moment", async () => {
    await w.observe(working("race"));
    for (let round = 0; round < 20; round++) {
      const results = await Promise.allSettled([w.alice, w.bob, w.carol].map((who) => acceptCommand(who, w.agentId, { text: "Mine", taskId: "race", messageId: `race-${round}` }, randomUUID(), w.options)));
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      for (const result of results) if (result.status === "rejected") expect(result.reason).toMatchObject(USED);
      const key = randomUUID();
      const same = await Promise.all([1, 2].map(() => acceptCommand(w.alice, w.agentId, { text: "Mine", taskId: "race", messageId: `same-${round}` }, key, w.options)));
      expect(same[0].id).toBe(same[1].id);
    }
  });
});
