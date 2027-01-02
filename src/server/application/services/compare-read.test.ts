import { describe, expect, it } from "vitest";
import type { ThreadMessage } from "../../../shared/task-types";
import type { JsonValue, TaskEventRecord, TaskRecord } from "../../domain/persistence-model";
import { judgeRead } from "./compare-read";
import { eventDigest } from "./event-identity";
import { eventSubject, object, question } from "./task-projection";
import { replayTaskLedger } from "./versioned-task-projection";

const CREATED = Date.UTC(2026, 0, 1);
const record = (changes: Partial<TaskRecord> = {}): TaskRecord => ({
  id: "local", organizationId: "org", agentId: "agent", tenant: "", remoteTaskId: "remote", remoteContextId: null, kind: "task", state: "TASK_STATE_WORKING", title: null,
  createdAt: new Date(CREATED), updatedAt: new Date(CREATED), remoteCreatedAt: null, remoteUpdatedAt: null, ownerUserId: null, ownerTeamId: null, terminalAt: null, version: 1, contentJson: {}, ...changes,
});
const snapshot = (state: string, text?: string, { id = "q", timestamp, role = "ROLE_AGENT" }: { id?: string; timestamp?: string; role?: string } = {}): JsonValue => ({ task: { id: "remote",
  status: { state: `TASK_STATE_${state}`, ...(timestamp ? { timestamp } : {}), ...(text === undefined ? {} : { message: { messageId: id, role, parts: [{ text }] } }) } } });
const stored = (text: string): ThreadMessage => ({ id: "q", role: "agent", fromStatus: true, timestamp: new Date(CREATED).toISOString(), parts: [{ id: "part-0", kind: "text", value: text, mediaType: "text/plain" }] });

describe("what a read of a task says", () => {
  const judge = (event: JsonValue, { state = "INPUT_REQUIRED", prompt, at, sent = false, listed = false }: { state?: string; prompt?: string; at?: string; sent?: boolean; listed?: boolean } = {}) =>
    judgeRead({ tasks: { latestPrompt: async () => prompt === undefined ? undefined : stored(prompt) }, commands: { sentSince: async () => sent } },
      record({ state: `TASK_STATE_${state}`, remoteUpdatedAt: at ? new Date(at) : null }), event, listed);

  it("is news if something differs and the agent's time cannot say which of the two is later", async () => {
    for (const [stored, read] of [[undefined, undefined], ["2026-01-01T10:00:01.900Z", undefined], [undefined, "2026-01-01T10:00:01Z"], ["2026-01-01T10:00:01.900Z", "2026-01-01T10:00:01Z"], ["2026-01-01T10:00:01Z", "2026-01-01T10:00:01Z"]]) {
      expect(await judge(snapshot("INPUT_REQUIRED", "Which region?", { timestamp: read }), { state: "WORKING", at: stored }), `${stored} and ${read}`).toBe("news");
      expect(await judge(snapshot("INPUT_REQUIRED", "Which region?", { timestamp: read }), { prompt: "Which drive?", at: stored }), `${stored} and ${read}`).toBe("news");
    }
    // Otherwise the time decides, as for every other event.
    for (const read of ["2026-01-01T10:00:00Z", "2026-01-01T10:00:01.500Z", "2026-01-01T10:00:02Z"])
      expect(await judge(snapshot("INPUT_REQUIRED", "Which region?", { timestamp: read }), { state: "WORKING", at: "2026-01-01T10:00:01.900Z" }), read).toBeUndefined();
  });

  it("is not news if only the question is missing, or stands in a list, which may shorten it", async () => {
    expect(await judge(snapshot("INPUT_REQUIRED"), { prompt: "Which drive?" })).toBeUndefined();
    expect(await judge(snapshot("INPUT_REQUIRED", "the person's own words", { role: "ROLE_USER" }), { prompt: "Which drive?" })).toBeUndefined();
    expect(await judge(snapshot("WORKING", "2 of 3"), { state: "WORKING", prompt: "1 of 3" })).toBeUndefined();
    expect(await judge(snapshot("INPUT_REQUIRED", "Which region?"), { state: "WORKING", listed: true })).toBeUndefined();
  });

  it("repeats the stored question only under another ID, and if nothing was sent since", async () => {
    const again = snapshot("INPUT_REQUIRED", "Which drive?", { id: "another" });
    expect(await judge(again, { prompt: "Which drive?" })).toBe("repeat");
    expect(await judge(again, { prompt: "Which drive?", listed: true })).toBe("repeat");
    expect(await judge(again, { prompt: "Which drive?", sent: true })).toBeUndefined();
    expect(await judge(snapshot("INPUT_REQUIRED", "Which drive?"), { prompt: "Which drive?" })).toBeUndefined();
  });
});

/** Small seeded generator, so a failure can be repeated from its seed. */
function random(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (share: number) => next() < share, below: (limit: number) => Math.floor(next() * limit), pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)] };
}

// Agents give exact times, whole seconds or none, and use their message IDs once, again or never the same. Their events arrive late, twice or not at all.
describe("a read that nothing overtook", () => {
  it("leaves the task as the agent shows it, whatever arrived before", async () => {
    const wrong: string[] = [];
    let reads = 0, news = 0;
    for (let seed = 1; seed <= 300 && !wrong.length; seed++) {
      const r = random(seed), times = r.pick(["none", "ms", "seconds", "mixed"] as const), ids = r.pick(["stable", "fresh", "reused"] as const);
      const task = record(), ledger: TaskEventRecord[] = [], keys = new Set<string>(), log = [`times ${times}, IDs ${ids}`], emitted: JsonValue[] = [], history: JsonValue[] = [];
      let now = CREATED, asked = 0, sentAt = -1, turn = "no-user", agent: { state: string; text?: string; id: string; since: number } = { state: "WORKING", id: "", since: now };
      const shows = (read: boolean): JsonValue => {
        const coarse = times === "seconds" || times === "mixed" && read;
        const message = agent.text === undefined ? undefined : { messageId: ids === "fresh" ? `fresh-${r.below(1e9)}` : agent.id, role: "ROLE_AGENT", parts: [{ text: agent.text }] };
        const status = { state: `TASK_STATE_${agent.state}`, ...(times === "none" ? {} : { timestamp: coarse ? `${new Date(agent.since).toISOString().slice(0, 19)}Z` : new Date(agent.since).toISOString() }), ...(message ? { message } : {}) };
        return read || r.chance(0.5) ? { task: { id: "remote", contextId: "c", history: [...(r.chance(0.3) ? history : []), ...(message && r.chance(0.3) ? [{ ...message, messageId: ids === "fresh" ? `fresh-${r.below(1e9)}` : agent.id }] : [])], status } } as JsonValue : { statusUpdate: { taskId: "remote", contextId: "c", status } } as JsonValue;
      };
      const append = (event: JsonValue, source: TaskEventRecord["source"], read?: string) => {
        const { kind, subject } = eventSubject(event), timestamp = object(subject.status).timestamp;
        const key = `${eventDigest(event)}${timestamp ? "" : turn}`;
        if (keys.has(key) && read !== "news") return;
        keys.add(key);
        ledger.push({ id: String(ledger.length), sequence: ledger.length + 1, taskId: task.id, organizationId: "org", agentId: "agent", source, sourceKey: String(ledger.length), eventKind: kind, receivedAt: new Date(now), remoteTimestamp: timestamp ? new Date(String(timestamp)) : null,
          payloadDigest: eventDigest(event), payloadJson: { event, projectionContext: { turnId: turn, ...(read ? { read } : {}) } }, sessionId: null, requestId: null, traceId: null, projectionVersion: 2 });
      };
      for (let step = 0; step < 14 && !wrong.length; step++) {
        now += r.pick([7, 90, 400, 1500]);
        const action = r.pick(["work", "ask", "ask", "stream", "late", "write", "read", "read"]);
        if (action === "work" || action === "ask") {
          // A new question, or one of the old ones in the same words.
          const number = r.chance(0.6) ? ++asked : 1 + r.below(asked || 1);
          agent = action === "work" ? { state: "WORKING", ...(r.chance(0.4) ? { text: `step ${step}` } : {}), id: `w${step}`, since: now } : { state: "INPUT_REQUIRED", text: `question ${number}`, id: ids === "reused" ? `q${number % 2}` : `q${number}`, since: now };
          log.push(`${now - CREATED} agent: ${agent.state} ${agent.text ?? ""} ${agent.id}`);
          if (r.chance(0.5)) emitted.push(shows(false));
        } else if (action === "write") {
          const message = { messageId: `user-${step}`, role: "ROLE_USER", parts: [{ text: "Go on" }] };
          append({ message: { ...message, taskId: "remote", contextId: "c" } }, "command_response"); turn = message.messageId; sentAt = now; history.push(message);
          append(shows(false), "command_response"); log.push(`${now - CREATED} somebody writes`);
        } else if (action !== "read") {
          if (action === "stream") emitted.push(shows(false));
          const event = action === "late" && emitted.length ? r.pick(emitted) : emitted.at(-1);
          if (event) { append(event, r.pick(["stream", "webhook"] as const)); log.push(`${now - CREATED} ${action}: ${JSON.stringify(event)}`); }
        } else {
          const event = shows(true), before = replayTaskLedger(task, "", ledger), prompt = before.state.prompt === null ? undefined : before.message(before.state.prompt), remote = before.state.remoteUpdatedAt ? new Date(before.state.remoteUpdatedAt) : null;
          const read = await judgeRead({ tasks: { latestPrompt: async () => prompt }, commands: { sentSince: async (_task, moment) => sentAt >= moment.getTime() } }, record({ state: before.head.state, remoteUpdatedAt: remote }), event, false);
          const at = Date.parse(String(object(eventSubject(event).subject.status).timestamp));
          if (read === "news" || !remote || !(at < remote.getTime())) append(event, "reconcile", read);
          const after = replayTaskLedger(task, "", ledger), shown = after.state.prompt === null ? undefined : after.message(after.state.prompt), status = object(eventSubject(event).subject.status);
          reads++; if (read === "news") news++;
          log.push(`${now - CREATED} read: ${JSON.stringify(event)} ${read}`);
          const waits = agent.state === "INPUT_REQUIRED";
          if (question(after.head.state, waits ? shown : undefined) !== question(String(status.state), waits ? { parts: [{ id: "", kind: "text", value: agent.text, mediaType: "text/plain" }] } : undefined))
            wrong.push(`seed ${seed}: stored ${after.head.state} ${shown?.parts[0]?.value}\n${log.join("\n")}`);
          // The same question does not fill the thread, however often the agent is read.
          if (read === "repeat" && after.view().messages.length > before.view().messages.length + (history.length ? 1 : 0)) wrong.push(`seed ${seed}: one more copy\n${log.join("\n")}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(news).toBeGreaterThan(reads / 50);
  }, 60_000);
});
