import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import type { PersonActor } from "../../application/ports/actor";
import { AcceptCommandService, parseCommandRequest } from "../../application/services/accept-command";
import type { JsonValue } from "../../domain/persistence-model";
import { accessFor } from "../../runtime/access";
import { startAgUiRun } from "../../runtime/ag-ui";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, working, type ApprovalWorld } from "./approvals.test.support";
import { DatabaseAuditLog } from "./audit-log";
import { OutboxMessageEntity, TaskCommandEntity } from "./entities";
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
