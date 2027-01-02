import type { AssembledArtifact } from "../../../shared/parts";
import type { DurableTaskView, ThreadMessage } from "../../../shared/task-types";
import type { JsonValue, TaskEventRecord } from "../../domain/persistence-model";

/** Raise when the meaning of the saved state changes; tasks saved with another version replay their ledger once. */
export const PROJECTION_STATE_VERSION = 2;

/**
 * What an answer of the agent is worth beside what is stored. It is kept with the event, so a replay decides the same.
 * For a read of a task, where nothing else was stored since it began:
 * - `news`: the agent says something else now, though neither its time nor its words show that this is later.
 * - `repeat`: it still waits for the answer to the stored question, now under another message ID, and was sent nothing since.
 *
 * For the answer to a message:
 * - `overtaken`: the newest question came while the message was on its way, so the answer can show what was before.
 */
export type ReadVerdict = "news" | "repeat" | "overtaken";

/** What the projector must remember between events and cannot read back from the projected content. Its size does not follow the event count. */
export interface ProjectionState {
  v: number;
  /** The last ledger row applied. */
  sequence: number;
  /** Agent time of the newest accepted status, in epoch milliseconds. */
  watermark: number | null;
  turn: string;
  lastUser: string | null;
  /** The message with what the agent said last in a status, so its newest question. The last one in the thread can be another: agents use an ID again. */
  prompt: string | null;
  remoteUpdatedAt: string | null;
  nextMessage: number;
  nextArtifact: number;
  /** Remote task IDs its messages refer to, kept because a reference can resolve later than it arrives. */
  references: string[];
}

export type TaskHead = Omit<DurableTaskView, "messages" | "artifacts">;
export type MarkKind = "status" | "chunk" | "artifact";
export interface TouchedKeys { messages: string[]; artifacts: string[]; marks: Array<{ kind: MarkKind; digest: string }> }
export interface MessageRow { value: ThreadMessage; position: number; clock: number }
export interface ArtifactRow { value: AssembledArtifact; position: number }
export interface MarkRow { kind: MarkKind; digest: string; value: JsonValue }
export interface ProjectionRows { messages: MessageRow[]; artifacts: ArtifactRow[]; marks: MarkRow[] }

/** The saved state cannot answer what this event needs. The caller replays the ledger instead. */
export class ReplayRequired extends Error {}

const markKey = (kind: MarkKind, digest: string) => `${kind}:${digest}`;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/**
 * The part of a task's projection that is in memory while events are applied, and what they changed. A `complete` one was
 * built by a full replay and holds every row. Otherwise asking for a row that was not loaded is an error, never "absent".
 */
export class ProjectionWork {
  private readonly messages = new Map<string, MessageRow>();
  private readonly clocks = new Map<string, number>();
  private readonly artifacts = new Map<string, ArtifactRow>();
  private readonly marks = new Map<string, MarkRow>();
  private readonly loaded = { messages: new Set<string>(), artifacts: new Set<string>(), marks: new Set<string>() };
  private readonly changed = { messages: new Set<string>(), artifacts: new Set<string>(), marks: new Set<string>() };

  private constructor(public head: TaskHead, public readonly state: ProjectionState, public readonly complete: boolean) {}

  static empty(head: TaskHead) {
    return new ProjectionWork(head, { v: PROJECTION_STATE_VERSION, sequence: 0, watermark: null, turn: "no-user", lastUser: null, prompt: null,
      remoteUpdatedAt: null, nextMessage: 0, nextArtifact: 0, references: [] }, true);
  }
  static resume(head: TaskHead, state: ProjectionState) { return new ProjectionWork(head, plain(state), false); }

  /** The keys not in memory yet. */
  missing(keys: TouchedKeys): TouchedKeys {
    return { messages: keys.messages.filter((id) => !this.loaded.messages.has(id)), artifacts: keys.artifacts.filter((id) => !this.loaded.artifacts.has(id)),
      marks: keys.marks.filter(({ kind, digest }) => !this.loaded.marks.has(markKey(kind, digest))) };
  }
  /** Adds stored rows. `keys` says what was asked for, so a key without a row is known to be absent. */
  load(keys: TouchedKeys, rows: ProjectionRows) {
    for (const id of keys.messages) this.loaded.messages.add(id);
    for (const id of keys.artifacts) this.loaded.artifacts.add(id);
    for (const { kind, digest } of keys.marks) this.loaded.marks.add(markKey(kind, digest));
    for (const row of rows.messages) { this.messages.set(row.value.id, row); this.clocks.set(row.value.id, row.clock); }
    for (const row of rows.artifacts) this.artifacts.set(row.value.artifactId, row);
    for (const row of rows.marks) this.marks.set(markKey(row.kind, row.digest), row);
  }
  private require(set: Set<string>, key: string) { if (!this.complete && !set.has(key)) throw new ReplayRequired("Projection row was not loaded."); }

  received(row: TaskEventRecord, receivedAt: string) {
    this.state.sequence = Math.max(this.state.sequence, row.sequence ?? 0);
    // Receipt time belongs to the ledger, never the wall clock at rebuild time.
    if (receivedAt > this.head.updatedAt) this.head = { ...this.head, updatedAt: receivedAt };
    const remote = row.remoteTimestamp?.toISOString();
    if (remote && (!this.state.remoteUpdatedAt || remote > this.state.remoteUpdatedAt)) this.state.remoteUpdatedAt = remote;
  }
  /** Moves the header, keeping the receipt time set by `received`. */
  setHead(view: DurableTaskView) {
    const { messages, artifacts, ...head } = view;
    void messages; void artifacts;
    this.head = { ...head, updatedAt: this.head.updatedAt };
  }

  message(id: string) { this.require(this.loaded.messages, id); return this.messages.get(id)?.value; }
  /** Records when a message was said. False when a newer copy is already known, unless this one counts `anyway`. */
  tick(id: string, clock: number, anyway = false) {
    this.require(this.loaded.messages, id);
    if (!anyway && clock < (this.clocks.get(id) ?? -Infinity)) return false;
    this.clocks.set(id, clock);
    return true;
  }
  putMessage(value: ThreadMessage) {
    const known = this.messages.get(value.id);
    // Which message is the last from a user depends on every message, so only a full replay can answer again.
    const recast = known !== undefined && known.value.role !== value.role;
    if (recast && !this.complete) throw new ReplayRequired("A message changed its role.");
    // By another author it is another message, said now and not where the first one stood: the newest question must stand last.
    this.messages.set(value.id, { value, position: known && !recast ? known.position : this.state.nextMessage++, clock: this.clocks.get(value.id)! });
    this.changed.messages.add(value.id);
    if (recast) {
      const users = [...this.messages.values()].filter((row) => row.value.role === "user").sort((a, b) => a.position - b.position);
      this.state.lastUser = users.at(-1)?.value.id ?? null;
    } else if (!known && value.role === "user") {
      this.state.lastUser = value.id;
    }
    for (const id of value.referenceTaskIds ?? []) if (!this.state.references.includes(id)) this.state.references.push(id);
  }

  artifact(id: string) { this.require(this.loaded.artifacts, id); return this.artifacts.get(id)?.value; }
  putArtifact(value: AssembledArtifact) {
    this.artifacts.set(value.artifactId, { value, position: this.artifacts.get(value.artifactId)?.position ?? this.state.nextArtifact++ });
    this.changed.artifacts.add(value.artifactId);
  }
  removeArtifact(id: string) { this.require(this.loaded.artifacts, id); if (this.artifacts.delete(id)) this.changed.artifacts.add(id); }

  mark(kind: MarkKind, digest: string) { const key = markKey(kind, digest); this.require(this.loaded.marks, key); return this.marks.get(key)?.value; }
  putMark(kind: MarkKind, digest: string, value: JsonValue) {
    const key = markKey(kind, digest);
    this.marks.set(key, { kind, digest, value });
    this.changed.marks.add(key);
  }

  /** A view that holds only the named rows, in their stored order. */
  viewOf(messageIds: string[], artifactIds: string[]): DurableTaskView {
    const ordered = <T extends { position: number }>(ids: string[], rows: Map<string, T>, loaded: Set<string>) =>
      [...new Set(ids)].flatMap((id) => { this.require(loaded, id); return rows.get(id) ?? []; }).sort((a, b) => a.position - b.position);
    return { ...this.head, messages: ordered(messageIds, this.messages, this.loaded.messages).map((row) => row.value),
      artifacts: ordered(artifactIds, this.artifacts, this.loaded.artifacts).map((row) => row.value) };
  }
  /** The whole view. Only a full replay holds it. */
  view(): DurableTaskView {
    if (!this.complete) throw new Error("Only a full replay holds the whole view.");
    return plain(this.viewOf([...this.messages.keys()], [...this.artifacts.keys()]));
  }
  /** Rows to write. After a full replay that is everything. */
  changes(): ProjectionRows & { removedArtifacts: string[] } {
    const pick = <T>(rows: Map<string, T>, changed: Set<string>) => this.complete ? [...rows.values()] : [...changed].flatMap((key) => rows.get(key) ?? []);
    return { messages: pick(this.messages, this.changed.messages), artifacts: pick(this.artifacts, this.changed.artifacts), marks: pick(this.marks, this.changed.marks),
      removedArtifacts: [...this.changed.artifacts].filter((id) => !this.artifacts.has(id)) };
  }
}
