import { describe, expect, it } from "vitest";
import type { JsonValue, TaskEventRecord, TaskRecord } from "../../domain/persistence-model";
import { taskTitle } from "../../../shared/task-view";
import { eventDigest } from "./event-identity";
import { reduceTaskLedger, replayTaskLedger } from "./versioned-task-projection";

const task: TaskRecord = {
  id: "local", organizationId: "org", agentId: "agent", tenant: "tenant", remoteTaskId: "remote", remoteContextId: null,
  kind: "task", state: "CORRUPT", title: "CORRUPT", createdAt: new Date(0), updatedAt: new Date(0),
  remoteCreatedAt: null, remoteUpdatedAt: null, ownerUserId: null, ownerTeamId: null, terminalAt: null, version: 1,
  contentJson: { messages: [{ id: "corrupt" }] },
};
function row(sequence: number, event: JsonValue, source: TaskEventRecord["source"] = "stream", turn = "no-user"): TaskEventRecord {
  const subject = event as { task?: { status: { timestamp?: string } }; statusUpdate?: { status: { timestamp?: string } } };
  const timestamp = subject.task?.status.timestamp ?? subject.statusUpdate?.status.timestamp;
  return { id: String(sequence), sequence, taskId: task.id, organizationId: task.organizationId, agentId: task.agentId,
    source, sourceKey: String(sequence), eventKind: "task", receivedAt: new Date(sequence * 1000), remoteTimestamp: timestamp ? new Date(timestamp) : null,
    payloadDigest: eventDigest(event), payloadJson: { event, projectionContext: { turnId: turn } }, projectionVersion: 2,
    sessionId: null, requestId: null, traceId: null };
}
const append = (text = "ha"): JsonValue => ({ artifactUpdate: { taskId: "remote", artifact: { artifactId: "text", parts: [{ text }] }, append: true } });
describe("REL-001/003 versioned ledger projection", () => {
  it("uses ledger sequence and scoped turn occurrences across event sources", () => {
    const events = [row(1, append()), row(2, append()), row(3, append(), "webhook"), row(4, append(), "webhook"), row(5, append(), "stream", "new-turn")];
    const first = reduceTaskLedger(task, "Agent", events);
    expect(first.artifacts[0]).toMatchObject({ parts: [{ value: "hahaha" }], updateCount: 3 });
    expect(reduceTaskLedger(task, "Agent", events.toReversed())).toEqual(first);
    expect(first.messages).toEqual([]);
    expect(first.title).toBeUndefined();
  });
  it("names a task by the first text a person wrote, also when an earlier message had none", () => {
    const from = (messageId: string, role: string, ...parts: JsonValue[]): JsonValue => ({ task: { id: "remote", status: { state: "TASK_STATE_WORKING" }, history: [{ messageId, role, parts }] } });
    const events = [row(1, from("m1", "ROLE_USER", { data: { amount: 3 } })), row(2, from("m2", "ROLE_AGENT", { text: "What for?" })), row(3, from("m3", "ROLE_USER", { text: "  " }, { url: "https://files.test/a" })),
      row(4, from("m4", "ROLE_USER", { data: 1 }, { text: " Pay the invoice " })), row(5, from("m5", "ROLE_USER", { text: "Quickly" }))];
    for (let count = 1; count <= events.length; count++) {
      const view = reduceTaskLedger(task, "Agent", events.slice(0, count));
      expect(view.title, String(count)).toBe(count < 4 ? undefined : "Pay the invoice");
      // The list has only the title, the task's own page also the messages. They say the same.
      expect(taskTitle({ ...view, messages: [] })).toBe(taskTitle(view));
    }
  });
  it("converges history and status messages without remote IDs across dialects", () => {
    const history: JsonValue = { task: { id: "remote", status: { state: "TASK_STATE_INPUT_REQUIRED" }, history: [
      { role: "ROLE_AGENT", parts: [{ text: "Earlier" }] }, { role: "ROLE_AGENT", parts: [{ text: "Continue?" }] },
    ] } };
    const prompt: JsonValue = { statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { role: "agent", parts: [{ kind: "text", text: "Continue?" }] } } } };
    const view = reduceTaskLedger(task, "Agent", [row(1, history), row(2, prompt, "webhook")]);
    expect(view.messages).toHaveLength(2);
    expect(view.messages[0].fromStatus).toBeFalsy();
    expect(view.messages[1].fromStatus).toBe(true);
    expect(view.transitions).toHaveLength(1);
  });
  it("rejects stale full snapshots and terminal regression while retaining valid artifacts", () => {
    const events = [
      row(1, { task: { id: "remote", status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-10-03T00:00:02Z" }, artifacts: [{ artifactId: "text", parts: [{ text: "Final" }] }] } }),
      row(2, { task: { id: "remote", status: { state: "TASK_STATE_WORKING", timestamp: "2026-10-03T00:00:01Z" }, artifacts: [{ artifactId: "text", parts: [{ text: "Stale" }] }] } }),
      row(3, { statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_WORKING" } } }),
    ];
    expect(reduceTaskLedger(task, "Agent", events)).toMatchObject({ state: "TASK_STATE_COMPLETED", artifacts: [{ parts: [{ value: "Final" }] }], transitions: [{ state: "TASK_STATE_COMPLETED" }] });
  });
  it("re-arms a timestamped prompt through an untimestamped command response and corrects later chunks", () => {
    const events = [
      row(1, { task: { id: "remote", status: { state: "TASK_STATE_INPUT_REQUIRED", timestamp: "2026-10-03T00:00:01Z" }, artifacts: [{ artifactId: "text", parts: [{ text: "Snapshot" }] }] } }),
      row(2, { task: { id: "remote", status: { state: "TASK_STATE_WORKING" } } }, "command_response", "reply"),
      row(3, append(" Extra"), "stream", "reply"),
      row(4, { task: { id: "remote", status: { state: "TASK_STATE_WORKING" }, artifacts: [{ artifactId: "text", parts: [{ text: "Snapshot" }] }] } }, "reconcile", "reply"),
    ];
    expect(reduceTaskLedger(task, "Agent", events)).toMatchObject({ state: "TASK_STATE_WORKING", artifacts: [{ parts: [{ value: "Snapshot" }] }] });
  });
  it("fails closed for foreign ledger/task/tenant identities", () => {
    const valid = row(1, { task: { id: "remote", status: { state: "TASK_STATE_WORKING" } } });
    for (const field of ["organizationId", "agentId", "taskId"]) expect(() => reduceTaskLedger(task, "Agent", [{ ...valid, [field]: "foreign" }])).toThrow("scope mismatch");
    expect(() => reduceTaskLedger(task, "Agent", [row(1, { task: { id: "foreign", status: { state: "TASK_STATE_WORKING" } } })])).toThrow("remote identity");
    expect(() => reduceTaskLedger(task, "Agent", [row(1, { task: { id: "remote", tenant: "foreign", status: { state: "TASK_STATE_WORKING" } } })])).toThrow("tenant");
    expect(() => reduceTaskLedger({ ...task, remoteContextId: "context" }, "Agent", [row(1, { task: { id: "remote", contextId: "foreign", status: { state: "TASK_STATE_WORKING" } } })])).toThrow("context");
  });
});

describe("WF-25 repeated status updates with the same state", () => {
  const working = (text: string, timestamp?: string): JsonValue => ({ statusUpdate: { taskId: "remote", status: {
    state: "TASK_STATE_WORKING", ...(timestamp ? { timestamp } : {}), message: { messageId: `m-${text}`, role: "ROLE_AGENT", parts: [{ text }] } } } });
  const texts = (view: ReturnType<typeof reduceTaskLedger>) => view.messages.map((message) => message.parts.map((part) => String(part.value)).join(""));

  it("keeps every message, in order, when each update carries its own timestamp", () => {
    const view = reduceTaskLedger(task, "Agent", [
      row(1, working("Reading documents", "2026-10-03T00:00:01Z")), row(2, working("Analyzing APIs", "2026-10-03T00:00:02Z")),
      row(3, working("Validating security", "2026-10-03T00:00:03Z")),
    ]);
    expect(texts(view)).toEqual(["Reading documents", "Analyzing APIs", "Validating security"]);
    expect(view.state).toBe("TASK_STATE_WORKING");
    expect(view.transitions?.filter((transition) => transition.state === "TASK_STATE_WORKING").length).toBeGreaterThanOrEqual(1);
  });

  it("keeps every message when updates have no timestamp, and records one working transition per turn", () => {
    const view = reduceTaskLedger(task, "Agent", [row(1, working("Reading documents")), row(2, working("Analyzing APIs")), row(3, working("Validating security"))]);
    expect(texts(view)).toEqual(["Reading documents", "Analyzing APIs", "Validating security"]);
    expect(view.transitions?.filter((transition) => transition.state === "TASK_STATE_WORKING")).toHaveLength(1);
  });

  it("is the same when the ledger is read in another order", () => {
    const events = [row(1, working("a", "2026-10-03T00:00:01Z")), row(2, working("b", "2026-10-03T00:00:02Z")), row(3, working("c"))];
    expect(reduceTaskLedger(task, "Agent", events.toReversed())).toEqual(reduceTaskLedger(task, "Agent", events));
  });

  it("does not let a repeated identical update duplicate its message", () => {
    const view = reduceTaskLedger(task, "Agent", [row(1, working("same", "2026-10-03T00:00:01Z")), row(2, working("same", "2026-10-03T00:00:01Z"), "webhook")]);
    expect(texts(view)).toEqual(["same"]);
  });
});

describe("messages that only the agent's loaded history carries", () => {
  const msg = (id: string, role = "ROLE_AGENT") => ({ messageId: id, role, parts: [{ text: `text ${id}` }] });
  const snapshot = (ids: string[], state = "TASK_STATE_WORKING"): JsonValue => ({ task: { id: "remote", status: { state }, history: ids.map((id) => msg(id, id.startsWith("u") ? "ROLE_USER" : "ROLE_AGENT")) } });
  const loaded = (sequence: number, event: JsonValue): TaskEventRecord => {
    const base = row(sequence, event, "reconcile");
    return { ...base, payloadJson: { event, projectionContext: { turnId: "no-user", historyRefresh: true } } };
  };
  const origins = (view: ReturnType<typeof reduceTaskLedger>) => Object.fromEntries(view.messages.map((message) => [message.id, message.origin ?? "received"]));

  it("labels only the messages nothing else carried, and leaves what was received live alone", () => {
    const live: JsonValue = { statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_WORKING", message: msg("a3") } } };
    const view = reduceTaskLedger(task, "Agent", [row(1, { message: { ...msg("u1", "ROLE_USER"), taskId: "remote" } }, "command_response"), row(2, live, "stream"),
      loaded(3, snapshot(["u1", "a1", "a2", "a3", "a4"]))]);
    expect(origins(view)).toEqual({ u1: "received", a3: "received", a1: "agent-history", a2: "agent-history", a4: "agent-history" });
  });

  it("is stable when the history is loaded again and when the ledger is rebuilt in another order", () => {
    const events = [row(1, snapshot(["a1"])), loaded(2, snapshot(["a1", "a2", "a3"])), loaded(3, snapshot(["a1", "a2", "a3"], "TASK_STATE_COMPLETED"))];
    const view = reduceTaskLedger(task, "Agent", events);
    expect(origins(view)).toEqual({ a1: "received", a2: "agent-history", a3: "agent-history" });
    expect(reduceTaskLedger(task, "Agent", events.toReversed())).toEqual(view);
  });

  it("does not relabel a message when Taskbay's own re-read carries it, but a live delivery makes it received", () => {
    const base = [loaded(1, snapshot(["a1", "a2"]))];
    const reread = reduceTaskLedger(task, "Agent", [...base, row(2, snapshot(["a1", "a2"], "TASK_STATE_COMPLETED"), "reconcile")]);
    expect(origins(reread)).toEqual({ a1: "agent-history", a2: "agent-history" });
    const delivered = reduceTaskLedger(task, "Agent", [...base, row(2, { message: { ...msg("a2"), taskId: "remote" } }, "stream")]);
    expect(origins(delivered)).toEqual({ a1: "agent-history", a2: "received" });
  });

  it("does not label the status message of the task, which the agent is saying now", () => {
    const current: JsonValue = { task: { id: "remote", status: { state: "TASK_STATE_INPUT_REQUIRED", message: msg("ask") }, history: [msg("a1")] } };
    expect(origins(reduceTaskLedger(task, "Agent", [loaded(1, current)]))).toEqual({ a1: "agent-history", ask: "received" });
  });
});

describe("what the agent asks now", () => {
  const status = (state: string, text?: string, { id = `m-${text}`, second }: { id?: string; second?: number } = {}): JsonValue => ({ statusUpdate: { taskId: "remote", status: { state: `TASK_STATE_${state}`,
    ...(second === undefined ? {} : { timestamp: new Date(second * 1000).toISOString() }), ...(text === undefined ? {} : { message: { messageId: id, role: "ROLE_AGENT", parts: [{ text }] } }) } } });
  const asks = (text: string, options?: { id?: string; second?: number }) => status("INPUT_REQUIRED", text, options);
  const news = (event: JsonValue) => ({ event, read: "news" });
  /** The state, and what the agent said last in a status. */
  const now = (...events: Array<JsonValue | { event: JsonValue; read: string }>) => {
    const work = replayTaskLedger(task, "Agent", events.map((entry, index) => { const read = entry && typeof entry === "object" && "read" in entry ? entry as { event: JsonValue; read: string } : undefined, event = read?.event ?? entry as JsonValue;
      return { ...row(index + 1, event), payloadJson: { event, projectionContext: { turnId: "no-user", ...(read ? { read: read.read } : {}) } } }; }));
    return [work.head.state.replace("TASK_STATE_", ""), work.state.prompt === null ? null : work.message(work.state.prompt)?.parts[0].value];
  };

  it("is another question, also without a time or within one second, but not one that arrives again or late", () => {
    for (const second of [undefined, 5]) {
      const at = { second };
      expect(now(asks("one", at), status("WORKING", undefined, at), asks("two", at)), String(second)).toEqual(["INPUT_REQUIRED", "two"]);
      for (const late of [asks("one", at), status("WORKING", undefined, at), status("WORKING", "step 2", at)])
        expect(now(asks("one", at), status("WORKING", undefined, at), asks("two", at), late), `${second}: ${JSON.stringify(late)}`).toEqual(["INPUT_REQUIRED", "two"]);
    }
  });

  it("is the message that came last, also if the status around it is known", () => {
    expect(now(status("WORKING", "step 1"), status("WORKING", "step 2"))).toEqual(["WORKING", "step 2"]);
    expect(now(asks("one"), asks("two"), asks("one", { id: "again" }))).toEqual(["INPUT_REQUIRED", "one"]);
  });

  it("is a question under an ID that the agent used before", () => {
    expect(now(asks("one", { id: "ask" }), asks("where", { id: "where" }), asks("two", { id: "ask" }))).toEqual(["INPUT_REQUIRED", "two"]);
    expect(now(asks("one", { id: "ask", second: 1 }), asks("where", { id: "where", second: 2 }), asks("one", { id: "ask", second: 3 }))).toEqual(["INPUT_REQUIRED", "one"]);
  });

  it("is not an earlier question that arrives once more without a time after somebody wrote, unless a read or the answer to a message says so", () => {
    const last = (source: TaskEventRecord["source"], { read, second, event }: { read?: string; second?: number; event?: JsonValue } = {}) => {
      const at = (number: number) => second === undefined ? {} : { second: number }, turn = "u1", late = event ?? asks("one", at(second!));
      const work = replayTaskLedger(task, "Agent", [row(1, asks("one", at(1))), row(2, { message: { messageId: turn, role: "ROLE_USER", parts: [{ text: "Go on" }], taskId: "remote" } }, "command_response"), row(3, asks("two", at(3)), "command_response", turn),
        { ...row(4, late, source, turn), payloadJson: { event: late, projectionContext: { turnId: turn, ...(read ? { read } : {}) } } }]);
      return [work.message(work.state.prompt!)?.parts[0].value, work.view().messages.length];
    };
    for (const source of ["webhook", "stream"] as const) {
      expect(last(source), source).toEqual(["two", 3]);
      expect(last(source, { event: asks("three") }), source).toEqual(["three", 4]);
      // With a time, that decides.
      expect([last(source, { second: 1 }), last(source, { second: 4 })], source).toEqual([["two", 3], ["one", 3]]);
    }
    expect(last("command_response", { read: "overtaken" })).toEqual(["two", 3]);
    expect([last("command_response"), last("reconcile", { read: "news" })]).toEqual([["one", 3], ["one", 3]]);
  });

  it("is what a read shows, if that is news, unless the task is finished", () => {
    expect(now(asks("one"), status("WORKING"), asks("one"))).toEqual(["WORKING", "one"]);
    expect(now(asks("one"), status("WORKING"), news(asks("one")))).toEqual(["INPUT_REQUIRED", "one"]);
    expect(now(asks("one"), asks("two"), news(asks("one")))).toEqual(["INPUT_REQUIRED", "one"]);
    // Whole seconds look older than what was said within the same second, also under the same message ID.
    expect(now(status("WORKING", "busy", { id: "only", second: 1.9 }), news(asks("one", { id: "only", second: 1 })))).toEqual(["INPUT_REQUIRED", "one"]);
    expect(now(status("COMPLETED"), news(asks("one")))).toEqual(["COMPLETED", null]);
  });
});

// People choose the IDs of their messages, and an agent that numbers its own makes it easy to guess the next one.
describe("a person's message with the ID of a question of the agent", () => {
  const person = (id: string) => ({ messageId: id, role: "ROLE_USER", parts: [{ text: `text ${id}` }], metadata: { tone: "calm" } });
  const agent = (id: string, text = `question ${id}`) => ({ messageId: id, role: "ROLE_AGENT", parts: [{ text }] });
  const sent = (id: string): JsonValue => ({ message: { ...person(id), taskId: "remote" } });
  const asks = (id: string, options: { text?: string; history?: JsonValue[]; second?: number } = {}): JsonValue => ({ task: { id: "remote", history: options.history ?? [],
    status: { state: "TASK_STATE_INPUT_REQUIRED", message: agent(id, options.text), ...(options.second === undefined ? {} : { timestamp: new Date(options.second * 1000).toISOString() }) } } });
  const ledger = (...events: JsonValue[]) => events.map((event, index) => row(index + 1, event));
  /** The thread in order. A star marks what the agent asks. */
  const thread = (...events: JsonValue[]) => reduceTaskLedger(task, "Agent", ledger(...events)).messages.map((message) => `${message.fromStatus ? "*" : ""}${String(message.parts[0].value)}`);

  it("gives way to the question, whatever the clocks say, and the question stands last", () => {
    expect(thread(sent("1"), sent("2"), asks("2", { second: 1.5 }))).toEqual(["text 1", "*question 2"]);
    // The agent may ask under the same ID again, and its history may have both.
    expect(thread(sent("1"), sent("2"), asks("2", { second: 1.5 }), asks("2", { second: 1.6, text: "another question" }))).toEqual(["text 1", "*another question"]);
    const history = [person("1"), person("2")];
    expect(thread(sent("1"), sent("2"), asks("2", { second: 1.5, history }), asks("2", { second: 1.5, history }))).toEqual(["text 1", "*question 2"]);
    // An ID two questions ahead: the first question does not come after the second.
    expect(thread(sent("1"), asks("q1"), sent("q3"), asks("q2"), sent("2"), asks("q3"))).toEqual(["text 1", "*question q1", "*question q2", "text 2", "*question q3"]);
    // What the agent says without asking is an ordinary message, and there the clock decides.
    const says = (second: number): JsonValue => ({ task: { id: "remote", history: [agent("2", "by the way")], status: { state: "TASK_STATE_WORKING", timestamp: new Date(second * 1000).toISOString() } } });
    expect([thread(sent("2"), says(0.5)), thread(sent("2"), says(1.5))]).toEqual([["text 2"], ["by the way"]]);
    const question = reduceTaskLedger(task, "Agent", ledger(sent("2"), asks("2"))).messages[0];
    expect([question.metadata, question.timestamp]).toEqual([undefined, new Date(2000).toISOString()]);
  });

  it("does not take the place of a question that is there already, and still begins a turn", () => {
    expect(thread(sent("1"), asks("2"), sent("2"))).toEqual(["text 1", "*question 2"]);
    const lastUser = (...events: JsonValue[]) => replayTaskLedger(task, "Agent", ledger(...events)).state.lastUser;
    expect(lastUser(sent("1"), asks("2"), sent("2"))).toBe("2");
    // So does one that takes the place of what the agent said without asking.
    expect(lastUser({ message: { ...agent("1"), taskId: "remote" } }, sent("2"), sent("1"))).toBe("1");
  });

  it("leaves a trace on the question, because whoever sent it may have started the work", () => {
    const marked = (...events: JsonValue[]) => reduceTaskLedger(task, "Agent", ledger(...events)).messages.filter((message) => message.alsoUser).map((message) => message.id);
    // Sent before the question or after it, known only from the history, and still there after the next read and in new words.
    for (const events of [[sent("2"), asks("2")], [asks("2"), sent("2")], [asks("2", { history: [person("2")] })], [asks("2", { history: [person("2")] }), asks("2", { text: "another question" })], [asks("2"), asks("2", { history: [person("2")] })]])
      expect(marked(...events), JSON.stringify(events)).toEqual(["2"]);
    expect(marked(sent("1"), asks("2", { history: [person("1")] }), sent("3"))).toEqual([]);
  });

  it("does not bring back an old question that arrives late", () => {
    const late = (id: string, state = "TASK_STATE_INPUT_REQUIRED"): JsonValue => ({ statusUpdate: { taskId: "remote", status: { state, timestamp: new Date(2000).toISOString(), message: agent(id) } } });
    expect(thread(sent("1"), sent("2"), asks("3", { second: 3 }), late("2"))).toEqual(["text 1", "text 2", "*question 3"]);
    // Under an ID of its own it is shown, but it is not what the agent asks. Neither is what it said while it worked.
    expect(thread(sent("1"), asks("3", { second: 3 }), late("2"), late("4", "TASK_STATE_WORKING"))).toEqual(["text 1", "*question 3", "question 2", "question 4"]);
  });

  it("leaves the order alone where both sides number their messages", () => {
    const history = ["1", "2"].flatMap((id) => [person(id), agent(id)]);
    const read = (...more: JsonValue[]): JsonValue => ({ task: { id: "remote", status: { state: "TASK_STATE_WORKING" }, history: [...history, ...more] } });
    expect(thread(read(), sent("3"), read(person("3")), read(person("3")))).toEqual(["question 1", "question 2", "text 3"]);
  });
});
