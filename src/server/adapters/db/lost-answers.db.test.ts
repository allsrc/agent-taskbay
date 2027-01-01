import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import { storedId } from "../../application/services/storable-event";
import type { JsonValue } from "../../domain/persistence-model";
import { startAgUiRun } from "../../runtime/ag-ui";
import { acceptCommand } from "../../runtime/commands";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { asking, onEachDatabase, pause, saying, working, type ApprovalWorld, type Target } from "./approvals.test.support";
import { SyncCursorEntity, TaskEntity } from "./entities";

/** An answer that Taskbay loses is a question that nobody was asked. So it stores what it gets, and where it cannot, it does not guess. */
onEachDatabase("an answer that did not get through", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const refused = (who: PersonActor, to: Target) => w.send(who, "yes, go ahead", to).then(() => undefined, (error: { kind?: string }) => error.kind);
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

  it("lets the sender go on in a known task as soon as it was read again", async () => {
    await w.send(w.alice, "start"); await w.run(working("read-again"));
    await lose(w.alice, { taskId: "read-again" });
    expect(await refused(w.alice, { taskId: "read-again" })).toBe("approval_unknown");
    // The agent says what it said before. That is an answer too: nothing was asked.
    const { id } = await w.task("read-again");
    await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { resourceKey: { $ne: id } }, { status: "stopped" });
    await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: id }, { status: "pending", availableAt: new Date() });
    await createReconciliationWorker({ ...w.options, gateway: { get: async () => working("read-again"), list: async () => { throw new Error("not asked"); } } }).runOne("reader", new AbortController().signal);
    await pause();
    expect(await refused(w.alice, { taskId: "read-again" })).toBeUndefined(); await w.run(working("read-again"));
  });

  it("holds a message that already waited when the answer to the one before it was lost", async () => {
    const first = await w.send(w.alice, "delete everything", { contextId: "in-a-row" });
    const second = await w.send(w.alice, "yes", { contextId: "in-a-row" });
    const others = await w.send(w.bob, "hello", { contextId: "in-a-row" });
    await w.run(new Error("broken")); await w.run(saying("never")); await w.run(working("in-a-row", "in-a-row"));
    expect([(await w.command(first.id)).status, (await w.command(second.id)).errorKind, (await w.command(others.id)).status]).toEqual(["uncertain", "approval_unknown", "succeeded"]);
  });
});
