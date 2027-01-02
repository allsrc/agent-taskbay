import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import type { PersonActor } from "../../application/ports/actor";
import type { JsonValue } from "../../domain/persistence-model";
import { startAgUiRun } from "../../runtime/ag-ui";
import { acceptCommand, createCommandDispatcher, waitForCommand } from "../../runtime/commands";
import { readConversationApprovals, readDecision } from "../../runtime/decisions";
import { createTaskObserver } from "../../runtime/task-persistence";
import { createAuditService } from "../../runtime/audit";
import { createNotificationFanout } from "../../runtime/notification-delivery";
import { listInbox } from "../../runtime/notifications";
import { NOTIFICATION_TOPIC } from "../../application/ports/notifications";
import { eventDigest } from "../../application/services/event-identity";
import { IGNORED_AT_ENDS_ESCAPED, conversationKey } from "../../domain/conversation";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, saying, timed, working, type ApprovalWorld, type Target } from "./approvals.test.support";
import { contextSql, laneSql } from "./conversation-sql";
import { Migration0014_CommandAuthorship } from "./migrations/Migration0014_CommandAuthorship";
import { AccessGrantEntity, DecisionExecutionEntity, DecisionRequestEntity, MembershipEntity, OutboxMessageEntity, SecurityAuditEntity, SyncCursorEntity, TaskCommandEntity } from "./entities";

onEachDatabase("an open approval holds its conversation", (open, postgres) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  /** Every way to reach a task: by its name, by its conversation, by another task in it, and as a reference. */
  const ways = (id: string): Array<[string, Target]> => [["task", { taskId: id }], ["conversation", { contextId: `ctx-${id}` }], ["task beside it", { taskId: `${id}-beside` }], ["reference", { config: { referenceTaskIds: [id] } }]];
  const beside = (id: string) => w.observe(working(`${id}-beside`, `ctx-${id}`));
  const refused = (who: PersonActor, to: Target) => w.send(who, "yes, go ahead", to).then(() => undefined, (error: { status: number; kind?: string }) => `${error.status} ${error.kind}`);
  const held = async (id: string, kind = "approval_open") => {
    const command = await w.command(id);
    expect(command).toMatchObject({ status: "rejected", errorKind: kind });
    expect(await w.orm.em.fork().count(SecurityAuditEntity, { action: "task.send.held", targetId: id })).toBe(1);
    return command;
  };
  const sentTexts = () => w.delivered.map((params) => params.text);

  it("refuses messages from everyone, whatever they name, and names the approval", async () => {
    const request = await w.start(w.alice, "open"); await beside("open");
    for (const who of [w.alice, w.bob, w.admin]) for (const [, to] of ways("open")) expect(await refused(who, to)).toBe("409 approval_open");
    await expect(w.send(w.bob, "yes", { taskId: "open" })).rejects.toMatchObject({ details: { kind: "approval_open", hidden: 0,
      requests: [{ id: request.id, taskId: request.taskId, title: "Approve open", status: "pending", expiresAt: request.expiresAt.toISOString() }] } });
    // A form, an answer over AG-UI and a new AG-UI run are messages like any other.
    await expect(acceptCommand(w.bob, w.agentId, { parts: [{ data: { yes: true }, mediaType: "application/json" }], taskId: "open" }, randomUUID(), w.options)).rejects.toMatchObject({ kind: "approval_open" });
    const agUi = (extra: object) => startAgUiRun(w.bob, w.agentId, { threadId: "ctx-open", runId: randomUUID(), messages: [{ id: randomUUID(), role: "user", content: "yes" }], ...extra }, new AbortController().signal, w.options);
    const interrupt = { interruptId: `task:${request.taskId}`, payload: "yes" };
    await expect(agUi({})).rejects.toMatchObject({ status: 409, kind: "approval_open" });
    await expect(agUi({ resume: [{ ...interrupt, status: "answered" }] })).rejects.toMatchObject({ status: 409, kind: "approval_open" });
    expect((await w.request(request.id)).status).toBe("pending");
    // The ways on: another conversation, and canceling.
    await w.send(w.alice, "something else", { contextId: "ctx-elsewhere" }); await w.run(saying("fine"));
    await (await agUi({ resume: [{ ...interrupt, status: "abandoned" }] })).cancel();
    await w.run(working("open", "ctx-open", "TASK_STATE_CANCELED"));
    // A finished task holds nothing any more, even before a worker closes its request.
    expect(await refused(w.alice, { contextId: "ctx-open" })).toBeUndefined();
    await w.run(saying("ok"));
  });

  it("refuses them whatever surrounds the ID of the conversation", async () => {
    const request = await w.start(w.alice, "spelled", "Team-Chat");
    for (const character of [..." \t\r\n\f\v\u0001\u001f\u0085\u00a0\u1680\u180e\u2007\u200b\u2028\u2029\u202f\u205f\u3000\ufeff"]) for (const contextId of [`${character}team-chat`, `TEAM-CHAT${character}`, `{${character} team-chat}`])
      expect(await refused(w.bob, { contextId }), JSON.stringify(contextId)).toBe("409 approval_open");
    await w.decide(w.admin, request, "reject"); await w.observe(working("spelled", "Team-Chat", "TASK_STATE_CANCELED"));
  });

  it("gives every ID the same key in SQL as in TypeScript, and its messages the same place in the queue", async () => {
    const pieces = [...JSON.parse(`"${IGNORED_AT_ENDS_ESCAPED}"`) as string, "A", "z", "Ä", "İ", "ß", "\u212a", "\"", "\\", "/", "<", "?", "'", "&", "-", "0", "\u007f", "\u200c", "\u2060", "\ue000", "😀"];
    let seed = 1;
    const next = (below: number) => { seed = seed * 48271 % 2147483647; return seed % below; };
    const ids = Array.from({ length: 4000 }, () => Array.from({ length: 1 + next(7) }, () => pieces[next(pieces.length)]).join(""));
    const rows = await w.orm.em.fork().getConnection().execute<Array<{ place: number; key: string | null; lane: string | null }>>(`select place::int, ${contextSql("id")} as key, ${laneSql("'agent'", contextSql("id"))} as lane
      from jsonb_array_elements_text(?::jsonb) with ordinality as x(id, place) order by place`, [JSON.stringify(ids)]);
    expect(rows).toHaveLength(ids.length);
    for (const [index, { key, lane }] of rows.entries()) {
      const expected = conversationKey(ids[index]);
      expect({ key, lane }, JSON.stringify(ids[index])).toEqual(expected ? { key: expected, lane: `agent:${eventDigest({ scope: expected })}` } : { key: null, lane: null });
    }
  });

  it("finds the tasks of a conversation through their index", async () => {
    const statements: string[] = [];
    await Migration0014_CommandAuthorship.prototype.up.call({ addSql: (statement: string) => { statements.push(statement); } } as never);
    expect(statements.filter((statement) => statement.includes("idx_tasks_conversation"))).toEqual([`create index "idx_tasks_conversation" on "tasks" ("agent_id", (${contextSql('"remote_context_id"')}));`]);
    const plan = await w.orm.em.fork().transactional(async (tx) => {
      const run = (statement: string, args: unknown[] = []) => tx.getConnection().execute<Array<Record<string, string>>>(statement, args, "all", tx.getTransactionContext());
      await run("set local enable_seqscan = off");
      return (await run(`explain select id from tasks t where t.agent_id = ? and ${contextSql("t.remote_context_id")} = ${contextSql("?")}`, [w.agentId, "team-chat"])).map((row: Record<string, string>) => row["QUERY PLAN"]).join("\n");
    });
    // The condition on the ID is answered by the index too, not only the one on the agent.
    expect(plan).toMatch(/idx_tasks_conversation[^]*Index Cond: .*btrim/);
  });

  it("holds messages also where people may review their own work", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    const request = await w.start(w.alice, "alone");
    expect(await refused(w.alice, { taskId: "alone" })).toBe("409 approval_open");
    await w.decide(w.alice, request, "reject");
    expect(await refused(w.alice, { taskId: "alone" })).toBeUndefined();
    await w.run(working("alone"));
  });

  it("does not show a request to someone who may not read it", async () => {
    await w.observe(asking("secret", "Secret title", { contextId: "ctx-shared" }), { skillId: "other" });
    await w.observe(working("visible", "ctx-shared"), { skillId: "public" });
    const scoped = await w.person("scoped"); await w.grant(scoped, "public");
    const failure = await w.send(scoped, "hello", { taskId: "visible" }).catch((error: { details: unknown }) => error);
    expect(failure).toMatchObject({ status: 409, details: { kind: "approval_open", hidden: 1, requests: [] } });
    expect(JSON.stringify(failure)).not.toContain("Secret");
    const { localId } = await w.observe(working("visible", "ctx-shared"), { skillId: "public" });
    expect(await readConversationApprovals(scoped, localId, w.options)).toEqual({ decisions: [], block: { kind: "approval_open", hidden: 1, requests: [] } });
  });

  it("answers a repeated key with the command it accepted before", async () => {
    await w.observe(working("repeat"));
    const first = await w.send(w.alice, "please", { taskId: "repeat" }, "repeat-key"); await w.run(working("repeat"));
    await w.observe(asking("repeat"));
    expect((await w.send(w.alice, "please", { taskId: "repeat" }, "repeat-key")).id).toBe(first.id);
    expect(await refused(w.alice, { taskId: "repeat" })).toBe("409 approval_open");
  });

  it("holds a message that waited while an approval opened, and records it", async () => {
    await w.observe(working("queued")); await beside("queued");
    for (const [way, to] of ways("queued")) {
      const waiting = await w.send(w.bob, `queued by ${way}`, to);
      const { localId } = await w.observe(asking("queued", `Approve by ${way}`));
      const request = await w.latest("queued");
      expect(await w.run(working("queued")), way).toBe(true);
      expect((await held(waiting.id)).lastError).toBe("Not sent: an approval opened in this conversation first.");
      expect(sentTexts()).not.toContain(`queued by ${way}`);
      // The person who sent it learns the same kind, without a list: they may have lost access meanwhile.
      const failure = await waitForCommand(w.bob, waiting.id, undefined, w.orm).catch((error: unknown) => error);
      expect(failure).toMatchObject({ status: 409, kind: "approval_open", details: undefined });
      const fact = await w.orm.em.fork().findOneOrFail(SecurityAuditEntity, { action: "task.send.held", targetId: waiting.id });
      expect(fact).toMatchObject({ actorType: "system", actorUserId: null, agentId: w.agentId, taskId: way === "task" ? localId : (await w.command(waiting.id)).taskId, dataJson: { reason: "command-dispatch", errorKind: "approval_open" } });
      expect(await w.run(working("queued")), "nothing is sent again").toBe(false);
      await w.decide(w.admin, request, "reject"); await w.observe(working("queued"));
    }
  });

  it("ends an AG-UI run whose message was held, with the reason as its code", async () => {
    await w.observe(working("ag-ui"));
    const run = (await startAgUiRun(w.bob, w.agentId, { threadId: "ctx-ag-ui", runId: "held-run", messages: [{ id: randomUUID(), role: "user", content: "yes" }] }, new AbortController().signal, w.options)).getReader();
    await w.observe(asking("ag-ui")); await w.run(working("ag-ui"));
    const events: Array<{ type: string; code?: string; message?: string }> = [];
    for (let next = await run.read(); !next.done; next = await run.read()) events.push(JSON.parse(new TextDecoder().decode(next.value).slice(6)));
    expect(events.map((event) => event.type)).toEqual(["RUN_STARTED", "RUN_ERROR"]);
    expect(events[1]).toMatchObject({ code: "approval_open", message: "Not sent: an approval opened in this conversation first." });
  });

  it("holds a message when an approval was opened and decided while it waited", async () => {
    for (const outcome of ["approve", "reject", "request_changes"] as const) {
      const id = `decided-${outcome}`;
      await w.observe(working(id));
      const waiting = await w.send(w.bob, `before ${outcome}`, { taskId: id });
      await w.observe(asking(id));
      await w.decide(w.admin, await w.latest(id), outcome);
      await w.run(working(id));
      await held(waiting.id);
      if (outcome === "approve") expect(await w.run(working(id))).toBe(true);
      // What is accepted after the decision goes out.
      const later = await w.send(w.bob, `after ${outcome}`, { taskId: id }); await w.run(working(id));
      expect((await w.command(later.id)).status).toBe("succeeded");
    }
    expect(sentTexts().filter((text) => String(text).startsWith("before "))).toEqual([]);
  });

  it("lets a message pass that was accepted after an approval ran out, though a worker closes it later", async () => {
    const request = await w.start(w.alice, "ran-out");
    await w.runOut(request.id);
    const waiting = await w.send(w.bob, "ran out", { taskId: "ran-out" });
    await w.service().expireDue();
    await w.run(working("ran-out"));
    expect((await w.command(waiting.id)).status).toBe("succeeded");
  });

  it("checks once more right before the message leaves", async () => {
    await w.observe(working("between"));
    const waiting = await w.send(w.bob, "in between", { taskId: "between" });
    await w.run(working("between"), () => w.observe(asking("between")));
    await held(waiting.id);
    expect(sentTexts()).not.toContain("in between");
  });

  /** This worker stands still for more than a minute, and another one gives up the message that it was about to send. */
  const takenOver = async () => {
    await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { status: "processing" }, { leaseUntil: new Date(0) });
    await createCommandDispatcher({ ...w.options, owner: "another worker", gateway: { dispatch: async () => { throw new Error("Nothing may be sent."); } } }).runOne();
  };

  it("sends nothing after another worker gave the message up, because people went on since", async () => {
    await w.observe(working("stood-still"));
    const late = await w.send(w.alice, "Delete the whole archive", { taskId: "stood-still" });
    await w.run(asking("stood-still"), async () => {
      await takenOver();
      // The wait for the lost answer is over as soon as the task was read again.
      await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: (await w.task("stood-still")).id }, { lastSyncedAt: new Date(Date.now() + 1000) });
    });
    expect([(await w.command(late.id)).status, sentTexts().includes("Delete the whole archive")]).toEqual(["uncertain", false]);
    // An approved text, after somebody else said no, and a cancel.
    const { execution } = await w.decide(w.bob, await w.start(w.alice, "stood-still-too"), "approve");
    const cancel = await acceptCommand(w.bob, w.agentId, { action: "cancelTask", taskId: "stood-still" }, randomUUID(), w.options);
    const before = w.delivered.length;
    await w.run(working("stood-still-too"), takenOver); await w.run(working("stood-still"), takenOver);
    expect([w.delivered.length, (await w.command(execution!.commandId)).status, (await w.command(cancel.id)).status]).toEqual([before, "uncertain", "uncertain"]);
  });

  it("checks again when it tries again", async () => {
    await w.observe(working("again"));
    const waiting = await w.send(w.bob, "try again", { taskId: "again" });
    await w.run(working("again"), async () => { throw new SafeDispatchRetry("The card could not be read."); });
    expect((await w.command(waiting.id)).status).toBe("pending");
    await w.observe(asking("again"));
    await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: waiting.id }, { availableAt: new Date() });
    await w.run(working("again"));
    await held(waiting.id);
  });

  it("judges a message that the previous release accepted by what it says", async () => {
    await w.observe(working("older"));
    const waiting = await w.send(w.bob, "from the old release", { taskId: "older" });
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: waiting.id }, { taskId: null, actorUserId: null });
    await w.observe(asking("older"));
    await w.run(working("older"));
    await held(waiting.id);
  });

  it("knows the task of a message that the previous release accepted also when its answer is lost", async () => {
    await w.send(w.bob, "start"); await w.run(working("older-lost"));
    const lost = await w.send(w.alice, "Delete the whole archive", { taskId: "older-lost" });
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: lost.id }, { taskId: null });
    await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: lost.id }, { orderingKey: null, payloadJson: { commandId: lost.id } });
    await w.run(new Error("The connection broke."));
    expect(await w.command(lost.id)).toMatchObject({ status: "uncertain", taskId: (await w.task("older-lost")).id });
    await w.observe(asking("older-lost", "Delete the whole archive"));
    await expect(w.decide(w.alice, await w.latest("older-lost"), "approve")).rejects.toMatchObject({ status: 403 });
    await w.decide(w.carol, await w.latest("older-lost"), "reject");
  });

  it("never holds a cancel", async () => {
    await w.observe(working("cancel"));
    const waiting = await acceptCommand(w.bob, w.agentId, { action: "cancelTask", taskId: "cancel" }, randomUUID(), w.options);
    await w.observe(asking("cancel"));
    await w.run(working("cancel", "ctx-cancel", "TASK_STATE_CANCELED"));
    expect((await w.command(waiting.id)).status).toBe("succeeded");
  });

  it("does not deliver an approved text when the agent asked something newer", async () => {
    const request = await w.start(w.alice, "overtaken");
    const { execution } = await w.decide(w.bob, request, "approve");
    await w.observe(asking("overtaken", "Something newer"));
    await w.run(working("overtaken"));
    await held(execution!.commandId);
    const detail = await readDecision(w.bob, request.id, w.options);
    expect(detail!.executions[0]).toMatchObject({ status: "failed", lastError: expect.stringContaining("Decide its newer request") });
    // Bob thought it was settled, so he is told, with a link to what the agent asks now.
    while (await createNotificationFanout(w.options).runOne());
    expect((await listInbox(w.bob, { unreadOnly: true, limit: 5 }, w.options)).items.find((item) => item.kind === "approval.not_sent"))
      .toMatchObject({ title: "Approved text was not sent", link: `/approvals/${(await w.latest("overtaken")).id}`, resolved: false });
  });

  it.each(["reject", "request_changes", "run out"] as const)("does not deliver it either once somebody answered the newer request with: %s", async (end) => {
    const id = `closed-${end.replace(" ", "-")}`;
    const { execution } = await w.decide(w.bob, await w.start(w.alice, id), "approve");
    await w.observe(asking(id, "Something newer")); const newer = await w.latest(id);
    if (end === "run out") await w.expire(newer.id); else await w.decide(w.carol, newer, end);
    const before = w.delivered.length;
    await w.run(working(id));
    expect((await held(execution!.commandId)).lastError).toContain("Decide its newer request"); expect(w.delivered).toHaveLength(before);
  });

  it("delivers it when a person opened a request meanwhile and took it back", async () => {
    const { execution } = await w.decide(w.bob, await w.start(w.alice, "taken-back"), "approve");
    await w.decide(w.alice, await w.propose(w.alice, "taken-back", "Or this?"), "reject");
    await w.run(working("taken-back"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  /** A plain question of the agent. Like some agents, it makes a new message ID whenever it is read, unless it is given one. */
  const question = (id: string, text: string, messageId: string = randomUUID(), state = "TASK_STATE_INPUT_REQUIRED"): JsonValue =>
    ({ task: { id, contextId: `ctx-${id}`, status: { state, message: { messageId, role: "ROLE_AGENT", parts: [{ text }], metadata: { readAt: randomUUID() } } } } });
  const OTHER = "Not sent: the agent now asks something else than what this text was written for.";

  it("does not deliver an approved text as the answer to a question that the agent asked later", async () => {
    const { request, execution } = await w.decide(w.bob, await w.start(w.alice, "other-question"), "approve");
    await w.observe(question("other-question", "Delete the backups too?"));
    const before = w.delivered.length; await w.run(working("other-question")); expect(w.delivered).toHaveLength(before);
    expect((await held(execution!.commandId)).lastError).toContain(OTHER);
    // The reviewer is told, and the approval's page says it.
    const fanout = createNotificationFanout({ orm: w.orm }); while (await fanout.runOne()) { /* All of them. */ }
    expect((await listInbox(w.bob, { unreadOnly: true, limit: 5 }, w.options)).items.find((item) => item.kind === "approval.not_sent" && item.link === `/approvals/${request.id}`)).toBeDefined();
    expect((await readDecision(w.bob, request.id, w.options))!.executions[0]).toMatchObject({ status: "failed", lastError: expect.stringContaining(OTHER) });
  });

  it("does not deliver it either when the question changed just before it leaves, or before the reviewer decided", async () => {
    const late = await w.decide(w.bob, await w.start(w.alice, "late-question"), "approve");
    await w.run(working("late-question"), () => w.observe(question("late-question", "Delete the backups too?")));
    expect((await held(late.execution!.commandId)).lastError).toContain(OTHER);
    const request = await w.start(w.alice, "early-question");
    await w.observe(question("early-question", "Delete the backups too?"));
    const early = await w.decide(w.bob, request, "approve"); await w.run(working("early-question"));
    expect((await held(early.execution!.commandId)).lastError).toContain(OTHER);
  });

  it("does not deliver it after another question either when the reviewer changed the text", async () => {
    const request = await w.start(w.alice, "edited-late"); await w.observe(question("edited-late", "Delete the backups too?"));
    const { execution } = await w.decide(w.bob, request, "edit", { edit: { kind: "send_message", text: "Yes, but keep a copy" } }); await w.run(working("edited-late"));
    expect((await held(execution!.commandId)).lastError).toContain(OTHER);
  });

  it("notices new words also under the message ID of the question that was approved", async () => {
    const ask = (text: string) => { const event = asking("same-id", "Delete it", { messageId: "the-question" }) as { task: { status: { message: { parts: JsonValue[] } } } }; event.task.status.message.parts[0] = { text }; return event as unknown as JsonValue; };
    await w.send(w.alice, "start"); await w.run(ask("Delete the copy?"));
    const request = await w.latest("same-id");
    await w.observe(ask("Delete the original?"));
    expect((await w.latest("same-id")).id).toBe(request.id); // The action is the same, so it is still the same request.
    const { execution } = await w.decide(w.bob, request, "approve"); await w.run(working("same-id"));
    expect((await held(execution!.commandId)).lastError).toContain(OTHER);
  });

  // PGlite has one connection, so only PostgreSQL can have two events at the same moment.
  it.runIf(postgres)("notices them also when they arrive at the moment in which the request opens", async () => {
    await w.send(w.alice, "start"); await w.run(working("same-moment"));
    const ask = (text: string) => { const event = asking("same-moment", "Delete it", { messageId: "same-moment-ask" }) as { task: { status: { message: { parts: JsonValue[] } } } }; event.task.status.message.parts[0] = { text }; return event as unknown as JsonValue; };
    const observe = (text: string, onObserved?: () => Promise<void>) => createTaskObserver({ organizationId: w.org, agentId: w.agentId, sessionId: randomUUID(), requestId: randomUUID(), source: "stream" }, { ...w.options, sourceKey: randomUUID(), onObserved })(ask(text));
    const waiting = () => w.orm.em.fork().getConnection().execute<unknown[]>("select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
    let stored = () => {}; const isStored = new Promise<void>((resolve) => { stored = resolve; });
    const first = observe("Delete the copy?", async () => { stored(); await vi.waitFor(async () => expect(await waiting()).toHaveLength(1), { timeout: 20_000, interval: 20 }); });
    await isStored; // Not in the callback: whatever starts there runs in the same transaction.
    await Promise.all([first, observe("Delete the original?")]);
    const { execution } = await w.decide(w.bob, await w.latest("same-moment"), "approve"); await w.run(working("same-moment"));
    expect((await held(execution!.commandId)).lastError).toContain(OTHER);
  }, 60_000);

  it("delivers a person's text for the question that stood there when they wrote it, however often the agent repeats it", async () => {
    const ask = () => w.observe(question("stood", "Which drive?"));
    await ask(); const proposal = await w.propose(w.alice, "stood", "The first one"); await ask();
    const { execution } = await w.decide(w.bob, proposal, "approve"); await ask(); await w.run(working("stood"), ask);
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  it.each(["after", "before"] as const)("never sends it as the answer to a question that its author did not see, which came %s somebody approved it", async (when) => {
    const folder = (id: string) => question(id, "Delete the staging copy?");
    for (const [id, before, after] of [[`unseen-${when}`, folder, (id: string) => question(id, "Delete the PRODUCTION database?")],
      // When it was written the agent asked nothing. Its first question is not what the text was meant for, and neither is a sign-in.
      [`unseen-idle-${when}`, (id: string) => question(id, "Looking around", undefined, "TASK_STATE_WORKING"), folder],
      [`unseen-sign-in-${when}`, folder, (id: string) => question(id, "Delete the staging copy?", undefined, "TASK_STATE_AUTH_REQUIRED")]] as const) {
      await w.observe(before(id));
      const proposal = await w.propose(w.alice, id, "Yes, delete it");
      if (when === "before") await w.observe(after(id));
      const { execution } = await w.decide(w.bob, proposal, "approve");
      if (when === "after") await w.observe(after(id));
      const sent = w.delivered.length; await w.run(working(id)); expect(w.delivered, id).toHaveLength(sent);
      expect((await held(execution!.commandId)).lastError, id).toContain(OTHER);
    }
  });

  it("delivers the version that was written for the question of now, by its author or by the reviewer", async () => {
    for (const by of ["author", "reviewer"]) {
      const id = `new-version-${by}`, text = { kind: "send_message" as const, text: "No, not that one" };
      await w.observe(question(id, "Delete the staging copy?")); const proposal = await w.propose(w.alice, id, "Yes, delete it");
      await w.observe(question(id, "Delete the PRODUCTION database?"));
      if (by === "author") { await w.service().revise({ principal: w.alice, requestId: proposal.id, action: text, expectedRevision: 1 }); await pause(); }
      // The reviewer says which question they read.
      const { execution } = await w.decide(w.bob, { id: proposal.id, currentRevision: by === "author" ? 2 : 1 }, by === "author" ? "approve" : "edit", by === "author" ? {} : { edit: text, question: (await readDecision(w.bob, proposal.id, w.options))!.question!.mark });
      await w.run(working(id));
      expect([(await w.command(execution!.commandId)).status, w.delivered.at(-1)!.text], by).toEqual(["succeeded", text.text]);
    }
  });

  it("delivers an approved text to an agent that does not wait for an answer, whatever it said meanwhile", async () => {
    const { execution } = await w.decide(w.bob, await w.start(w.alice, "went-on"), "approve");
    await w.observe(question("went-on", "I went on without you", undefined, "TASK_STATE_WORKING")); await w.run(working("went-on"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  it("delivers the approvals of two waiting tasks in one conversation", async () => {
    const first = await w.start(w.alice, "pair-one", "ctx-pair");
    await w.observe(asking("pair-two", undefined, { contextId: "ctx-pair" }));
    const second = await w.latest("pair-two");
    for (const [request, id] of [[first, "pair-one"], [second, "pair-two"]] as const) {
      const { execution } = await w.decide(w.bob, request, "approve");
      await w.run(working(id, "ctx-pair"));
      expect((await w.command(execution!.commandId)).status, id).toBe("succeeded");
    }
  });

  it("does not take an approval that was not given as permission", async () => {
    const endings: Array<[string, (request: DecisionRequestEntity) => Promise<unknown>]> = [
      ["expired", (request) => w.expire(request.id)],
      ["rejected", (request) => w.decide(w.bob, request, "reject")],
      ["changes", (request) => w.decide(w.bob, request, "request_changes")],
      ["undelivered", async (request) => { const { execution } = await w.decide(w.bob, request, "approve"); await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: execution!.commandId }, { status: "rejected" }); }],
      ["replaced", async (request) => { const own = await w.propose(w.alice, "end-replaced", "ping").catch((error: { status: number }) => error.status); expect(own).toBe(409); await w.expire(request.id);
        const later = await w.propose(w.alice, "end-replaced", "ping"); await w.decide(w.alice, later, "reject"); }],
    ];
    for (const [ending, end] of endings) {
      const id = `end-${ending}`;
      const request = await w.start(w.alice, id); await beside(id);
      await end(request);
      for (const [way, to] of ways(id)) expect(await refused(w.alice, to), `${ending}, by ${way}`).toBe("409 approval_unanswered");
      await expect(w.send(w.alice, "yes", { taskId: id })).rejects.toMatchObject({ details: { kind: "approval_unanswered", hidden: 0, requests: [{ id: request.id }] } });
      // Empty the queue, then someone who had no part in the work answers. After that the question counts as answered for everyone.
      while (await w.run(saying("ok"))) { /* The failed delivery above. */ }
      expect(await refused(w.carol, { taskId: id }), ending).toBeUndefined();
      await w.run(working(id, undefined, "TASK_STATE_INPUT_REQUIRED"));
      expect(await refused(w.alice, { taskId: id }), ending).toBeUndefined();
      await w.run(working(id));
    }
  });

  it("refuses the starter while an approved text is still queued", async () => {
    const request = await w.start(w.alice, "queued-approval");
    await w.decide(w.bob, request, "approve");
    expect(await refused(w.alice, { taskId: "queued-approval" })).toBe("409 approval_unanswered");
    await w.run(working("queued-approval", undefined, "TASK_STATE_INPUT_REQUIRED"));
    expect(await refused(w.alice, { taskId: "queued-approval" })).toBeUndefined();
    await w.run(working("queued-approval"));
  });

  it("does not take an answer that is still on its way as given", async () => {
    // The approval was given, but the agent turns its delivery down.
    const approved = await w.start(w.alice, "refused-delivery");
    const { execution } = await w.decide(w.bob, approved, "approve");
    let during: string | undefined;
    await w.run(new RemoteRejection("unsupported_operation", -32004), async () => { during = await refused(w.alice, { taskId: "refused-delivery" }); });
    expect(during).toBe("409 approval_unanswered");
    expect((await w.command(execution!.commandId)).status).toBe("rejected");
    // Someone else answers after a rejection, but the agent cannot be reached.
    const rejected = await w.start(w.alice, "unreachable");
    await w.decide(w.bob, rejected, "reject");
    const reply = await w.send(w.carol, "do not do it", { taskId: "unreachable" });
    for (let attempt = 0; attempt < 3; attempt++) {
      await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: reply.id }, { availableAt: new Date() });
      await w.run(working("unreachable"), async () => { during = await refused(w.alice, { taskId: "unreachable" }); throw new SafeDispatchRetry("The card could not be read."); });
      expect(during, `attempt ${attempt}`).toBe("409 approval_unanswered");
    }
    expect((await w.command(reply.id)).status).toBe("failed");
    expect(await refused(w.alice, { taskId: "unreachable" })).toBe("409 approval_unanswered");
  });

  it("does not take an approval as given when its delivery was lost", async () => {
    const question = asking("lost-delivery");
    await w.send(w.alice, "start"); await w.run(question);
    const request = await w.latest("lost-delivery");
    const { execution } = await w.decide(w.bob, request, "approve"); await w.run(new Error("The connection broke."));
    await w.observe(question); // The agent still asks the same.
    expect([(await w.command(execution!.commandId)).status, (await w.latest("lost-delivery")).id, (await w.task("lost-delivery")).state]).toEqual(["uncertain", request.id, "TASK_STATE_INPUT_REQUIRED"]);
    for (const [way, to] of [["task", { taskId: "lost-delivery" }], ["conversation", { contextId: "ctx-lost-delivery" }]] as const) expect(await refused(w.alice, to), way).toBe("409 approval_unanswered");
    expect((await readConversationApprovals(w.alice, request.taskId, w.options))!.block).toMatchObject({ kind: "approval_unanswered", requests: [{ id: request.id }] });
    // Somebody else may answer, and then it is answered for everyone.
    expect(await refused(w.carol, { taskId: "lost-delivery" })).toBeUndefined(); await w.run(working("lost-delivery", undefined, "TASK_STATE_INPUT_REQUIRED"));
    expect(await refused(w.alice, { taskId: "lost-delivery" })).toBeUndefined(); await w.run(working("lost-delivery"));
  });

  it("tries again when the check itself fails, because nothing was sent", async () => {
    const request = await w.start(w.alice, "check-fails");
    const { execution } = await w.decide(w.bob, request, "approve");
    const failing = vi.spyOn(DatabaseApprovalGate.prototype, "delivery").mockRejectedValue(new Error("Connection terminated"));
    try {
      await w.run(working("check-fails"));
      expect(await w.command(execution!.commandId)).toMatchObject({ status: "pending", lastError: "Taskbay could not prepare the command for dispatch; retry scheduled." });
      expect(await refused(w.alice, { taskId: "check-fails" })).toBe("409 approval_unanswered");
    } finally { failing.mockRestore(); }
    await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: execution!.commandId }, { availableAt: new Date() });
    await w.run(working("check-fails"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
    expect(sentTexts().filter((text) => text === "Yes: Approve check-fails")).toHaveLength(1);
  });

  it("lets the starter steer the task again once the agent went on without an approval", async () => {
    const request = await w.start(w.alice, "went-on"); await w.expire(request.id);
    expect(await refused(w.alice, { taskId: "went-on" })).toBe("409 approval_unanswered");
    await w.observe(working("went-on"));
    expect(await refused(w.alice, { taskId: "went-on" })).toBeUndefined();
    await w.run(working("went-on"));
  });

  it("does not let a person's request replace the one the agent opened", async () => {
    const request = await w.start(w.alice, "replace");
    await expect(w.propose(w.alice, "replace", "ping", { expiresAt: new Date(Date.now() + 1000) })).rejects.toMatchObject({ status: 409, message: "The agent is waiting for a decision on its own request. Decide that one first." });
    await w.decide(w.bob, request, "request_changes");
    await expect(w.propose(w.bob, "replace", "ping")).rejects.toMatchObject({ status: 409, message: "The agent's own request was sent back for changes. Submit a revised proposal on that request instead." });
    expect(await w.orm.em.fork().count(DecisionRequestEntity, { taskId: request.taskId })).toBe(1);
    // The agent itself may ask something newer, and a person may once its request ran out.
    await w.observe(asking("replace", "Newer"));
    expect((await w.request(request.id)).status).toBe("superseded");
    const newer = await w.latest("replace");
    await w.runOut(newer.id);
    await w.propose(w.alice, "replace", "archive it instead");
    expect((await w.request(newer.id)).status).toBe("expired");
    // Nor may a caller take the key of a request that an agent will open.
    await expect(w.propose(w.alice, "replace", "x", { requestKey: `agent:${request.taskId}:m1` })).rejects.toMatchObject({ status: 400 });
  });

  /** Every request of the agent on a task by now, the newest last. `asking` makes a new message ID each time, as some agents do whenever they are read. */
  const requestsOn = async (id: string) => (await w.orm.em.fork().find(DecisionRequestEntity, { taskId: (await w.task(id)).id, requesterUserId: null }, { orderBy: { createdAt: "asc" } })).map((request) => request.status);

  it("lets somebody decide the request of an agent that has a new message ID on every read", async () => {
    const request = await w.start(w.alice, "renewed");
    const notices = () => w.orm.em.fork().count(OutboxMessageEntity, { topic: NOTIFICATION_TOPIC }), before = await notices();
    for (let read = 0; read < 3; read++) await w.observe(asking("renewed"));
    expect([await requestsOn("renewed"), await notices()]).toEqual([["pending"], before]);
    // What Bob opened a while ago he can still approve, and the text is sent, also when the agent is read once more just before.
    const { execution } = await w.decide(w.bob, request, "approve");
    await w.observe(asking("renewed")); await w.run(working("renewed"), () => w.observe(asking("renewed")));
    expect([(await w.command(execution!.commandId)).status, await requestsOn("renewed")]).toEqual(["succeeded", ["approved"]]);
  });

  it("lets the agent ask the same again only after somebody wrote to it, whatever became of its request", async () => {
    await w.decide(w.bob, await w.start(w.alice, "once-more"), "reject"); await w.observe(asking("once-more"));
    expect(await requestsOn("once-more")).toEqual(["rejected"]);
    // A message that Taskbay held back says nothing to the agent.
    const dave = await w.operator("dave"), stopped = await w.send(dave, "No", { taskId: "once-more" });
    await w.enabled(dave, false); await w.run(working("once-more")); await held(stopped.id, "sender_not_permitted");
    await w.observe(asking("once-more"));
    expect(await requestsOn("once-more")).toEqual(["rejected"]);
    // One that it answers with the same question does, and so does one whose answer was lost, by the name of the task or of its conversation.
    await w.send(w.bob, "No, keep it", { taskId: "once-more" }); await w.run(asking("once-more"));
    expect(await requestsOn("once-more")).toEqual(["rejected", "pending"]);
    for (const [round, to] of [{ taskId: "once-more" }, { contextId: "ctx-once-more" }].entries()) {
      await w.decide(w.bob, await w.latest("once-more"), "reject");
      await w.send([w.carol, w.admin][round], "I said no", to); await w.run(new Error("The connection broke.")); await w.observe(asking("once-more"));
      expect((await requestsOn("once-more")).slice(2), JSON.stringify(to)).toEqual([...Array(round).fill("rejected"), "pending"]);
    }
    await w.decide(w.admin, await w.latest("once-more"), "reject");
  });

  it("lets the agent ask the same again after it answered somebody directly in the conversation, but not after a message to another task", async () => {
    await w.decide(w.bob, await w.start(w.alice, "spoken"), "reject"); await w.observe(working("beside", "ctx-spoken"));
    await w.send(w.carol, "Go on here", { taskId: "beside" }); await w.run(working("beside", "ctx-spoken")); await w.observe(asking("spoken"));
    expect(await requestsOn("spoken")).toEqual(["rejected"]);
    await w.send(w.bob, "Sorry, I was wrong. Please ask again", { contextId: "ctx-spoken" }); await w.run(saying("I ask again", "ctx-spoken")); await w.observe(asking("spoken"));
    expect(await requestsOn("spoken")).toEqual(["rejected", "pending"]);
    for (const who of [w.alice, w.bob, w.carol]) expect(await w.refused(who, { taskId: "spoken" })).toBe("approval_open");
    await w.decide(w.admin, await w.latest("spoken"), "reject");
  });

  it.each<[string, (id: string) => JsonValue | Error]>([
    ["answered directly", (id) => saying("Done, and the next one?", `ctx-${id}`)], ["answered with another task", (id) => working(`${id}-next`, `ctx-${id}`)],
    ["lost", () => new Error("The connection broke.")], ["refused by the agent", () => new RemoteRejection("invalid_request", -32602)],
  ])("opens what the agent asks again while a message is on its way as soon as that is %s", async (outcome, answer) => {
    const id = `batch-${outcome.replaceAll(" ", "-")}`;
    await w.decide(w.bob, await w.start(w.alice, id), "approve");
    // The agent got the text, worked on it, and asks for the next one in the same words before the answer arrives.
    let meanwhile: string[] = [];
    await w.run(answer(id), async () => { await w.observe(timed(working(id))); await w.observe(timed(asking(id))); meanwhile = await requestsOn(id); });
    expect([meanwhile, await requestsOn(id), await w.refused(w.alice, { taskId: id })]).toEqual([["approved"], ["approved", "pending"], "approval_open"]);
    await w.decide(w.carol, await w.latest(id), "reject");
  });

  it("takes other words, another title or another risk for a new request", async () => {
    const ask = (change: { text?: string; title?: string; risk?: string }) => { const event = asking("reworded") as { task: { status: { message: { parts: [{ text: string }, { data: { title: string; risk: string } }] } } } }; const [words, { data }] = event.task.status.message.parts;
      words.text = change.text ?? words.text; data.title = change.title ?? data.title; data.risk = change.risk ?? data.risk; return event as unknown as JsonValue; };
    await w.start(w.alice, "reworded");
    for (const [count, change] of [{ text: "May I delete the original?" }, { title: "Something else" }, { risk: "low" }].entries()) {
      await w.observe(ask(change)); await w.observe(ask(change));
      expect(await requestsOn("reworded"), JSON.stringify(change)).toEqual([...Array(count + 1).fill("superseded"), "pending"]);
    }
  });

  it("does not let an older request of the agent that arrives late replace the newer one", async () => {
    const at = (title: string, ms: number) => { const { task } = asking("arrives-late", title) as { task: { status: object } }; return { ...task.status, timestamp: new Date(Date.now() + ms).toISOString() }; };
    await w.observe({ task: { id: "arrives-late", contextId: "ctx-arrives-late", status: at("Newer", 0) } } as JsonValue);
    await w.observe({ statusUpdate: { taskId: "arrives-late", contextId: "ctx-arrives-late", status: at("Older", -60_000) } } as JsonValue);
    expect([await requestsOn("arrives-late"), (await w.latest("arrives-late")).title]).toEqual([["pending"], "Newer"]);
    // What it said while it worked does not take the place of the question either, so the answer to that is still sent.
    await w.observe({ statusUpdate: { taskId: "arrives-late", contextId: "ctx-arrives-late", status: { state: "TASK_STATE_WORKING", timestamp: new Date(Date.now() - 30_000).toISOString(), message: { messageId: "busy", role: "ROLE_AGENT", parts: [{ text: "Looking around" }] } } } });
    const { execution } = await w.decide(w.bob, await w.latest("arrives-late"), "approve"); await w.run(working("arrives-late"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
  });

  it("opens a request for a message with a very long ID, once", async () => {
    for (const length of [195, 196, 255]) {
      const event = asking(`long-${length}`, undefined, { messageId: "m".repeat(length) });
      await w.observe(event); await w.observe(event);
      expect(await w.orm.em.fork().count(DecisionRequestEntity, { taskId: (await w.task(`long-${length}`)).id }), String(length)).toBe(1);
    }
  });

  it("does not send a message whose sender lost access while it waited", async () => {
    const leaver = await w.operator("leaver"); await w.observe(working("left"));
    const losses: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      ["deactivated", () => w.enabled(leaver, false), () => w.enabled(leaver, true)],
      ["demoted", () => w.orm.em.fork().nativeUpdate(MembershipEntity, { id: leaver.membershipId }, { role: "viewer" }), () => w.orm.em.fork().nativeUpdate(MembershipEntity, { id: leaver.membershipId }, { role: "operator" })],
      ["without a grant", () => w.orm.em.fork().nativeUpdate(AccessGrantEntity, { subjectId: leaver.membershipId }, { enabled: false }), () => w.orm.em.fork().nativeUpdate(AccessGrantEntity, { subjectId: leaver.membershipId }, { enabled: true })],
    ];
    for (const [label, lose, regain] of losses) {
      const waiting = await w.send(leaver, `from someone ${label}`, { taskId: "left" });
      await lose(); await w.run(working("left")); await regain();
      expect((await held(waiting.id, "sender_not_permitted")).lastError, label).toBe("Not sent: the sender no longer has access to this agent.");
      expect(sentTexts()).not.toContain(`from someone ${label}`);
    }
    // A process of the previous release stored no sender with the message, but its audit entry names one.
    const older = await w.send(leaver, "from an older process", { taskId: "left" });
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: older.id }, { actorUserId: null });
    await w.enabled(leaver, false); await w.run(working("left")); await w.enabled(leaver, true);
    await held(older.id, "sender_not_permitted");
    const { entries } = await createAuditService(w.options).page(w.admin, { group: "commands", limit: 5 });
    expect(entries.find((entry) => entry.kind === "task.send.held")!.data).toMatchObject({ commandId: older.id, senderUserId: leaver.userId });
    // A decision stands: it was valid when it was made.
    const request = await w.start(w.alice, "stands");
    const { execution } = await w.decide(leaver, request, "approve");
    await w.enabled(leaver, false); await w.run(working("stands"));
    expect((await w.command(execution!.commandId)).status).toBe("succeeded");
    expect((await w.orm.em.fork().findOneOrFail(DecisionExecutionEntity, { commandId: execution!.commandId }))).toBeTruthy();
  });

  it("tells a screen exactly what the server would refuse", async () => {
    const request = await w.start(w.alice, "screen"); await beside("screen");
    const read = (who: PersonActor, id: string) => readConversationApprovals(who, id, w.options);
    const besideId = (await w.task("screen-beside")).id;
    for (const id of [request.taskId, besideId]) {
      const seen = (await read(w.bob, id))!;
      expect(seen.block).toMatchObject({ kind: "approval_open", hidden: 0, requests: [{ id: request.id }] });
      expect(seen.decisions).toMatchObject([{ id: request.id, agentName: "Agent", viewer: { mayDecide: true, mayReject: true, barred: null } }]);
    }
    expect((await read(w.alice, request.taskId))!.decisions).toMatchObject([{ viewer: { mayDecide: false, mayReject: true, barred: "starter" } }]);
    await w.decide(w.bob, request, "reject");
    expect(await read(w.alice, request.taskId)).toMatchObject({ decisions: [], block: { kind: "approval_unanswered", requests: [{ id: request.id, status: "rejected" }] } });
    expect(await read(w.bob, request.taskId)).toEqual({ decisions: [], block: null });
    expect(await read(await w.person("stranger"), request.taskId)).toBeUndefined();
    expect(await read(w.bob, "not-an-id")).toBeUndefined();
  });

  it.runIf(postgres)("lets people send, agents ask and reviewers decide at the same time without a deadlock", async () => {
    const began = new Date();
    for (let round = 0; round < 50; round++) {
      const id = `race-${round}`;
      await w.observe(asking(id));
      const request = await w.latest(id);
      const settled = await Promise.allSettled([
        w.decide(w.bob, request, "approve"), w.decide(w.carol, request, "reject"), w.send(w.alice, `race ${round}`, { taskId: id }), w.observe(asking(id, "Newer")),
        w.send(w.carol, `beside ${round}`, { contextId: `ctx-${id}` }), w.run(working(id)), w.run(working(id)), w.service().sweep(),
      ]);
      // Refusals are fine. Anything without a status is a database error, such as a deadlock.
      for (const result of settled) if (result.status === "rejected") expect((result.reason as { status?: number }).status, String(result.reason)).toBeTypeOf("number");
    }
    while (await w.run(saying("done"))) { /* Whatever the last rounds left. */ }
    const stuck = await w.orm.em.fork().count(TaskCommandEntity, { status: { $in: ["pending", "dispatching", "uncertain"] } as never, idempotencyKey: { $like: "decision:%" }, createdAt: { $gte: began } });
    expect(stuck).toBe(0);
  }, 120_000);
});
