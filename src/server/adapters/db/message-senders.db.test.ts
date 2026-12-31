import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ThreadMessage } from "../../../shared/task-types";
import type { JsonValue } from "../../domain/persistence-model";
import type { PersonActor } from "../../application/ports/actor";
import { acceptCommand } from "../../runtime/commands";
import { readTaskFeed } from "../../runtime/subscriptions";
import { withTaskQueries } from "../../runtime/task-persistence";
import { RemoteRejection } from "../../application/ports/remote-errors";
import { asking, onEachDatabase, pause, saying, working, type ApprovalWorld } from "./approvals.test.support";
import { DatabaseAuditLog } from "./audit-log";
import { TaskCommandEntity } from "./entities";

onEachDatabase("who sent a message", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const said = (message: ThreadMessage) => (message.parts[0] ? String(message.parts[0].value) : "");
  const contentPage = (who: PersonActor = w.admin) => withTaskQueries(who, (queries, organizationId) => queries.contentPage(organizationId), w.orm, w.store);
  /** The senders of a task's messages by text, after checking that every read of content agrees. */
  const senders = async (remote: string, who: PersonActor = w.admin) => {
    const { id } = await w.task(remote);
    const detail = await withTaskQueries(who, (queries, organizationId) => queries.detail(organizationId, id), w.orm, w.store);
    const onPage = (await contentPage(who)).tasks.find((task) => task.localId === id);
    const inStream = (await readTaskFeed(who, id, 0, w.orm)).view;
    const of = (messages: ThreadMessage[] | undefined) => (messages ?? []).map((message) => [said(message), message.sender]);
    expect(of(onPage?.messages)).toEqual(of(detail?.messages));
    expect(of(inStream?.messages)).toEqual(of(detail?.messages));
    return Object.fromEntries(of(detail?.messages));
  };
  const person = (who: PersonActor) => ({ userId: who.userId, name: who.displayName });
  const unknown = { userId: null, name: "Unknown sender" };
  const history = (messageId: string, text: string): JsonValue => ({ messageId, role: "ROLE_USER", parts: [{ text }] });

  it("names the author of each message, and the approver with the approval for an approved text", async () => {
    await w.send(w.alice, "Clean up"); await w.run(working("named"));
    await w.send(w.bob, "Only staging", { taskId: "named" }); await w.run(asking("named", "Delete staging"));
    const request = await w.latest("named");
    await w.decide(w.carol, request, "approve"); await w.run(working("named"));
    expect(await senders("named", w.bob)).toEqual({ "Clean up": person(w.alice), "Only staging": person(w.bob), "May I?": undefined,
      "Yes: Delete staging": { ...person(w.carol), approvalId: request.id } });
  });

  it("leaves out the sender of a message that did not come from Taskbay", async () => {
    const task = working("outside") as { task: Record<string, JsonValue> };
    await w.observe({ task: { ...task.task, history: [history("theirs", "From elsewhere")] } }, { origin: "discovered" });
    expect(await senders("outside")).toEqual({ "From elsewhere": undefined });
  });

  it("ignores a message with the same ID in another conversation, and names nobody when several people used it in one", async () => {
    const send = async (who: PersonActor, text: string, to: object) => { await acceptCommand(who, w.agentId, { text, messageId: "same", ...to }, randomUUID(), w.options); await pause(); };
    await send(w.alice, "First", {}); await w.run(working("reused"));
    await send(w.bob, "Elsewhere", {}); await w.run(working("reused-elsewhere"));
    expect(await senders("reused")).toEqual({ First: person(w.alice) });
    expect(await senders("reused-elsewhere")).toEqual({ Elsewhere: person(w.bob) });
    // The same person may use an ID again.
    await send(w.alice, "Again", { taskId: "reused" }); await w.run(working("reused"));
    expect(await senders("reused")).toEqual({ First: person(w.alice) });
    await send(w.carol, "Mine now", { taskId: "reused" }); await w.run(working("reused"));
    expect(await senders("reused")).toEqual({ First: unknown });
    // The outcome of the first is not known, so the agent may know the ID by either text.
    await send(w.alice, "Lost", { messageId: "lost-first" }); await w.run(new Error("Connection broke."));
    await send(w.bob, "Arrived", { messageId: "lost-first" }); await w.run(working("reused-lost"));
    expect(await senders("reused-lost")).toEqual({ Arrived: unknown });
    // The first was answered with a plain message, so the task stores the second. The agent has both.
    await send(w.alice, "Aside", { taskId: "reused", messageId: "aside" }); await w.run(saying("Noted"));
    await send(w.bob, "On topic", { taskId: "reused", messageId: "aside" }); await w.run(working("reused"));
    expect(await senders("reused")).toEqual({ First: unknown, "On topic": unknown });
    // A task from elsewhere that happens to use an ID which someone here used in another conversation.
    await w.observe({ task: { ...(working("reused-outside") as { task: Record<string, JsonValue> }).task, history: [history("same", "Not from here")] } }, { origin: "discovered" });
    expect(await senders("reused-outside")).toEqual({ "Not from here": undefined });
  });

  it("does not take a message for an approval because its ID looks like one", async () => {
    const request = await w.start(w.alice, "forged");
    const { decision } = await w.decide(w.bob, request, "approve"); await w.run(working("forged"));
    for (const [text, messageId] of [["Delete all", `decision-${randomUUID()}`], ["And the backups", `decision-${decision.id}`]]) {
      await acceptCommand(w.carol, w.agentId, { text, taskId: "forged", messageId }, randomUUID(), w.options); await w.run(working("forged"));
    }
    expect(await senders("forged")).toEqual({ "start forged": person(w.alice), "May I?": undefined, "Yes: Approve forged": unknown, "Delete all": person(w.carol) });
  });

  it("puts nobody's name, and no approval, on another text that the agent returns under a used ID", async () => {
    const answer = (remote: string, ...messages: JsonValue[]) => ({ task: { ...(working(remote) as { task: Record<string, JsonValue> }).task, history: messages } });
    const again = (who: PersonActor, text: string, taskId: string, messageId: string) => acceptCommand(who, w.agentId, { text, taskId, messageId }, randomUUID(), w.options);
    const first = await w.send(w.alice, "Only staging"); await w.run(answer("swapped", history(first.messageId, "Only staging")));
    expect(await senders("swapped")).toEqual({ "Only staging": person(w.alice) });
    await again(w.carol, "Delete production", "swapped", first.messageId); await w.run(answer("swapped", history(first.messageId, "Delete production")));
    expect(await senders("swapped")).toEqual({ "Delete production": unknown });
    // An agent may refuse a message and still keep it.
    const kept = await w.send(w.alice, "Read the logs", { taskId: "swapped" }); await w.run(working("swapped"));
    await again(w.carol, "Drop the logs", "swapped", kept.messageId); await w.run(new RemoteRejection("unsupported_operation", -32004));
    await w.observe(answer("swapped", history(kept.messageId, "Drop the logs")));
    expect(await senders("swapped")).toEqual({ "Delete production": unknown, "Drop the logs": unknown });

    const request = await w.start(w.alice, "swapped-approval"); const { decision } = await w.decide(w.bob, request, "approve"); await w.run(working("swapped-approval"));
    const id = `decision-${decision.id}`;
    // Bob's own message is his, but it is not the text he approved.
    await again(w.bob, "And the backups", "swapped-approval", id); await w.run(answer("swapped-approval", history(id, "And the backups")));
    expect((await senders("swapped-approval"))["And the backups"]).toEqual(person(w.bob));
    await again(w.carol, "And the accounts", "swapped-approval", id); await w.run(answer("swapped-approval", history(id, "And the accounts")));
    expect((await senders("swapped-approval"))["And the accounts"]).toEqual(unknown);
  });

  it("does not count a message that Taskbay held back, which the agent never had", async () => {
    const first = await w.send(w.alice, "Start here"); await w.run(working("held-back"));
    await acceptCommand(w.carol, w.agentId, { text: "Too late", taskId: "held-back", messageId: first.messageId }, randomUUID(), w.options); await pause();
    await w.observe(asking("held-back")); await w.run(working("never"));
    expect(await senders("held-back")).toEqual({ "Start here": person(w.alice), "May I?": undefined });
  });

  it("finds the author that the previous release kept only in the audit trail, and says when there is none", async () => {
    await w.send(w.alice, "Old one"); await w.run(working("old-row")); const { id } = await w.task("old-row");
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { taskId: id }, { actorUserId: null });
    expect(await senders("old-row")).toEqual({ "Old one": person(w.alice) });
    // A command without a person: stored by a release that accepted one with nobody signed in, and so without an audit fact.
    const append = vi.spyOn(DatabaseAuditLog.prototype, "append").mockResolvedValueOnce(undefined);
    await w.send(w.alice, "Nobody's"); append.mockRestore();
    await w.run(working("no-author"));
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { taskId: (await w.task("no-author")).id }, { actorUserId: null });
    expect(await senders("no-author")).toEqual({ "Nobody's": unknown });
  });

  it("still names someone who was deactivated", async () => {
    const dana = await w.operator("dana");
    await w.send(dana, "Before I go"); await w.run(working("left")); await w.enabled(dana, false);
    expect(await senders("left")).toEqual({ "Before I go": person(dana) });
  });

  it("says in the stream what a person may do with the task, like its detail", async () => {
    await w.observe(working("standing")); const { id } = await w.task("standing");
    const reader = await w.person("reader"); await w.grant(reader, null, "read");
    expect((await readTaskFeed(w.bob, id, 0, w.orm)).view?.canOperate).toBe(true);
    expect((await readTaskFeed(reader, id, 0, w.orm)).view?.canOperate).toBe(false);
  });

  it("asks for the people of a page once, however many tasks it has", async () => {
    const execute = vi.spyOn(Object.getPrototypeOf(w.orm.em.getConnection()) as { execute: (...args: unknown[]) => unknown }, "execute");
    const page = async (limit: number) => {
      execute.mockClear();
      const { tasks } = await withTaskQueries(w.admin, (queries, organizationId) => queries.contentPage(organizationId, limit), w.orm, w.store);
      const sql = execute.mock.calls.map(([query]) => String(query));
      return { tasks: tasks.length, all: sql.length, people: sql.filter((query) => /task_commands|from users/.test(query)).length };
    };
    for (let index = 0; index < 50; index++) { await w.send(index % 2 ? w.alice : w.bob, "Hello"); await w.run(working(`bulk-${index}`)); }
    try {
      const [ten, fifty] = [await page(10), await page(50)];
      expect([ten.tasks, fifty.tasks]).toEqual([10, 50]);
      expect([ten.people, fifty.people]).toEqual([2, 2]); // The commands and the names.
      expect(fifty.all - ten.all).toBe(40); // The content of each task, and nothing else.
    } finally { execute.mockRestore(); }
  }, 60_000);
});
