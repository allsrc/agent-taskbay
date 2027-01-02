import { describe, expect, it } from "vitest";
import type { JsonValue, TaskEventRecord, TaskEventSource, TaskRecord } from "../../domain/persistence-model";
import { eventDigest } from "../services/event-identity";
import { ProjectionWork, ReplayRequired, type ProjectionState, type TaskHead } from "./projection";
import { applyTaskEvent, replayTaskLedger, startProjection, touchedKeys } from "../services/versioned-task-projection";

// Live processing applies one event to saved rows; a rebuild replays the ledger. Whatever arrives, both must end in the same projection.
const task: TaskRecord = {
  id: "local", organizationId: "org", agentId: "agent", tenant: "", remoteTaskId: "remote", remoteContextId: null,
  kind: "task", state: "TASK_STATE_UNSPECIFIED", title: null, createdAt: new Date(0), updatedAt: new Date(0),
  remoteCreatedAt: null, remoteUpdatedAt: null, ownerUserId: null, ownerTeamId: null, terminalAt: null, version: 1, contentJson: {},
};
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Small seeded generator, so a failure can be repeated from its seed. */
function random(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (share: number) => next() < share, below: (limit: number) => Math.floor(next() * limit), pick: <T>(items: T[]) => items[Math.floor(next() * items.length)] };
}

function randomLedger(seed: number, length: number): TaskEventRecord[] {
  const r = random(seed);
  const parts = () => r.pick<JsonValue[]>([[{ text: r.pick(["ha", "yes", "Continue?", " "]) }], [{ data: { step: r.below(3) } }], [{ url: "https://files.test/a.pdf", filename: "a.pdf" }], [], [{ text: "" }]]);
  const message = (role = r.pick(["ROLE_USER", "ROLE_AGENT", "agent", "user"])) => ({
    ...(r.chance(0.8) ? { messageId: `m${r.below(8)}` } : {}), role, parts: parts(),
    ...(r.chance(0.2) ? { referenceTaskIds: [`ref-${r.below(3)}`] } : {}), ...(r.chance(0.2) ? { metadata: { tone: r.below(2) } } : {}),
  });
  const timestamp = () => r.chance(0.5) ? { timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, r.below(length))).toISOString() } : {};
  // Final states are rare, because they end most of what can still happen.
  const status = () => ({ state: r.chance(0.04) ? r.pick(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED"]) : r.pick(["TASK_STATE_WORKING", "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_SUBMITTED"]), ...timestamp(), ...(r.chance(0.4) ? { message: message() } : {}) });
  const artifact = () => ({ artifactId: `a${r.below(4)}`, ...(r.chance(0.3) ? { name: "Report" } : {}), parts: parts() });
  const event = (): JsonValue => copy(r.pick<() => unknown>([
    () => ({ message: { ...message(), taskId: "remote" } }),
    () => ({ statusUpdate: { taskId: "remote", status: status(), ...(r.chance(0.3) ? { metadata: { author: "sub" } } : {}) } }),
    () => ({ artifactUpdate: { taskId: "remote", artifact: artifact(), append: r.chance(0.7), ...(r.chance(0.3) ? { lastChunk: true } : {}) } }),
    () => ({ artifactUpdate: { taskId: "remote", artifact: artifact(), append: true } }),
    () => ({ task: { id: "remote", contextId: "context", status: status(), history: Array.from({ length: r.below(4) }, () => message()), artifacts: Array.from({ length: r.below(3) }, artifact) } }),
  ])()) as JsonValue;
  const seen: JsonValue[] = [];
  return Array.from({ length }, (_, index) => {
    // Repeats matter: the same event arrives on a stream, by webhook and in a poll.
    const value = seen.length && r.chance(0.3) ? r.pick(seen) : event();
    seen.push(value);
    const subject = Object.values(value as Record<string, { status?: { timestamp?: string } }>)[0];
    return {
      id: String(index + 1), sequence: index + 1, taskId: task.id, organizationId: task.organizationId, agentId: task.agentId,
      source: r.pick<TaskEventSource>(["stream", "webhook", "reconcile", "command_response"]), sourceKey: String(index), eventKind: "event",
      receivedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)), remoteTimestamp: subject.status?.timestamp ? new Date(subject.status.timestamp) : null,
      payloadDigest: eventDigest(value), projectionVersion: 2, sessionId: null, requestId: null, traceId: null,
      payloadJson: { event: value, projectionContext: { ...(r.chance(0.8) ? { turnId: r.pick(["no-user", "m1", "m2"]) } : {}), ...(r.chance(0.1) ? { historyRefresh: true } : {}), ...(r.chance(0.1) ? { finalRead: true } : {}), ...(r.chance(0.1) ? { read: r.pick(["news", "repeat"]) } : {}) } },
    };
  });
}

/** Stands in for the database: everything goes through JSON, and only rows that were asked for come back. */
class Saved {
  head!: TaskHead; state!: ProjectionState;
  messages = new Map<string, string>(); artifacts = new Map<string, string>(); marks = new Map<string, string>();
  written = 0;
  save(work: ProjectionWork) {
    const changes = work.changes();
    if (work.complete) { this.messages.clear(); this.artifacts.clear(); this.marks.clear(); }
    this.head = copy(work.head); this.state = copy(work.state);
    for (const id of changes.removedArtifacts) this.artifacts.delete(id);
    for (const row of changes.messages) this.messages.set(row.value.id, JSON.stringify(row));
    for (const row of changes.artifacts) this.artifacts.set(row.value.artifactId, JSON.stringify(row));
    for (const row of changes.marks) this.marks.set(`${row.kind}:${row.digest}`, JSON.stringify(row));
    this.written = changes.messages.length + changes.artifacts.length + changes.marks.length;
  }
  apply(row: TaskEventRecord) {
    const work = ProjectionWork.resume(copy(this.head), this.state);
    const keys = work.missing(touchedKeys(work, row));
    const read = (rows: Map<string, string>, wanted: string[]) => wanted.flatMap((key) => rows.has(key) ? [JSON.parse(rows.get(key)!)] : []);
    work.load(keys, { messages: read(this.messages, keys.messages), artifacts: read(this.artifacts, keys.artifacts), marks: read(this.marks, keys.marks.map((mark) => `${mark.kind}:${mark.digest}`)) });
    applyTaskEvent(work, task, row);
    this.save(work);
  }
  snapshot() {
    const rows = (map: Map<string, string>) => [...map].map(([key, value]) => [key, JSON.parse(value)]).sort(([a], [b]) => String(a).localeCompare(String(b)));
    return { head: this.head, state: this.state, messages: rows(this.messages), artifacts: rows(this.artifacts), marks: rows(this.marks) };
  }
}
const replayed = (ledger: TaskEventRecord[]) => { const saved = new Saved(); saved.save(replayTaskLedger(task, "Agent", ledger)); return saved; };

describe("incremental projection", () => {
  it("matches a full replay after every event, whatever arrives", () => {
    let applied = 0; let replays = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const ledger = randomLedger(seed, 40);
      let saved = new Saved();
      saved.save(startProjection(task, "Agent"));
      for (const [index, row] of ledger.entries()) {
        const expected = replayed(ledger.slice(0, index + 1));
        try { saved.apply(row); applied += 1; }
        catch (error) { if (!(error instanceof ReplayRequired)) throw error; replays += 1; saved = replayed(ledger.slice(0, index + 1)); }
        expect(saved.snapshot(), `seed ${seed}, event ${index + 1}`).toEqual(expected.snapshot());
      }
    }
    // A message that changes its author asks for a replay. That is the exception, or this test would prove nothing.
    expect(replays).toBeGreaterThan(0);
    expect(applied).toBeGreaterThan(replays * 5);
  }, 30_000);

  it("keeps part IDs unique in an artifact assembled from chunks", () => {
    for (let seed = 1; seed <= 50; seed += 1) for (const artifact of replayTaskLedger(task, "Agent", randomLedger(seed, 40)).view().artifacts)
      expect(new Set(artifact.parts.map((part) => part.id)).size).toBe(artifact.parts.length);
  });

  it("takes the title from the first text of a person, also when messages turn out to be from someone else", () => {
    const events: JsonValue[] = [
      { message: { messageId: "m1", role: "ROLE_USER", parts: [{ url: "https://files.test/a.pdf" }], taskId: "remote" } },
      { message: { messageId: "m2", role: "ROLE_USER", parts: [{ text: "Plan the trip" }], taskId: "remote" } },
      { message: { messageId: "m1", role: "ROLE_AGENT", parts: [{ text: "Here it is" }], taskId: "remote" } },
    ];
    const titles = (list: JsonValue[]) => list.map((_, count) => replayTaskLedger(task, "Agent", list.slice(0, count + 1).map((event, index) => ({ ...randomLedger(1, 1)[0], id: String(index), sequence: index + 1, remoteTimestamp: null, payloadDigest: eventDigest(event), payloadJson: { event } }))).head.title);
    expect(titles(events)).toEqual([undefined, "Plan the trip", "Plan the trip"]);
    const said = (role: string): JsonValue => ({ message: { messageId: "m1", role, parts: [{ text: "Book a hotel" }], taskId: "remote" } });
    expect(titles([said("ROLE_AGENT"), said("ROLE_USER")])).toEqual([undefined, "Book a hotel"]);
  });

  it("writes only the rows an event touches", () => {
    const message = (index: number): JsonValue => ({ statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_WORKING", message: { messageId: `m${index}`, role: "ROLE_AGENT", parts: [{ text: `Step ${index}` }] } } } });
    const row = (sequence: number): TaskEventRecord => ({ ...randomLedger(1, 1)[0], id: String(sequence), sequence, remoteTimestamp: null, payloadDigest: eventDigest(message(sequence)), payloadJson: { event: message(sequence), projectionContext: { turnId: "no-user" } } });
    const saved = replayed(Array.from({ length: 200 }, (_, index) => row(index + 1)));
    expect(saved.messages.size).toBe(200);
    saved.apply(row(201));
    expect(saved.messages.size).toBe(201);
    expect(saved.written).toBe(1);
  });

  it("refuses to treat a row that was not loaded as absent", () => {
    const work = ProjectionWork.resume(startProjection(task, "Agent").head, startProjection(task, "Agent").state);
    expect(() => work.message("m1")).toThrow(ReplayRequired);
    expect(() => work.view()).toThrow("full replay");
  });
});
