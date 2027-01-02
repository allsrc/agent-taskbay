import { createHash } from "node:crypto";
import { extractMessages, normalizeParts } from "../../../shared/content";
import type { DurableTaskView } from "../../../shared/task-types";
import { stateName } from "../../../shared/task-view";
import type { JsonValue, TaskEventRecord, TaskRecord } from "../../domain/persistence-model";
import { sameConversation } from "../../domain/conversation";
import { terminalTask, waitingTask } from "../../domain/task-state";
import { eventDigest } from "./event-identity";
import { ProjectionWork, type ReadVerdict, type TouchedKeys } from "../ports/projection";
import { eventSubject, isUser, object, projectTaskEvent, question, titleFrom } from "./task-projection";

export const TASK_PROJECTOR_VERSION = 2;
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
const text = (value: string) => createHash("sha256").update(value).digest("hex");

/** True when a wire artifact carries something to show. An absent or empty one never erases what was received. */
function hasContent(artifact: Record<string, unknown>): boolean {
  return Array.isArray(artifact.parts) && artifact.parts.some((part) => {
    const value = object(part);
    return Boolean(value.text) || ["raw", "url", "data", "file"].some((key) => value[key] !== undefined && value[key] !== null && value[key] !== "");
  });
}

const words = (message: Record<string, unknown>) => ({ parts: normalizeParts(message.parts) });
const contentIdentity = (value: Record<string, unknown>) => eventDigest(json({
  role: isUser(value.role) ? "ROLE_USER" : "ROLE_AGENT", parts: normalizeParts(value.parts), metadata: value.metadata ?? null,
}));

/** Every artifact the subject names, as the assembler finds them (an artifact can be wrapped once more). */
const artifactIds = (subject: Record<string, unknown>) => [...new Set([...(Array.isArray(subject.artifacts) ? subject.artifacts : []), ...(subject.artifact ? [subject.artifact] : [])]
  .map(object).flatMap((item) => [item.artifactId, object(item.artifact).artifactId]).filter((id) => id !== undefined).map(String))];

/** Reads one ledger row in the light of the state before it. Everything the row can look up or change is named here. */
function readRow(work: ProjectionWork, row: TaskEventRecord) {
  const envelope = object(row.payloadJson);
  const raw = (envelope.event ?? row.payloadJson) as JsonValue;
  const { kind, subject, remoteTaskId } = eventSubject(raw);
  const context = object(envelope.projectionContext);
  const epoch = typeof context.turnId === "string" ? context.turnId : work.state.turn;
  const stamp = row.remoteTimestamp?.getTime() ?? -Infinity;
  const status = object(subject.status);
  const state = typeof status.state === "string" ? status.state : undefined;
  const messages = extractMessages(raw).map((message) => ({
    // A message without an ID gets the same identity whether it arrives in a status, history, or direct message envelope.
    id: String(message.messageId || `derived:${eventDigest(json({ content: contentIdentity(message), turn: epoch }))}`), message,
  }));
  const update = ["artifactUpdate", "taskArtifactUpdate"].includes(kind);
  const artifact = object(subject.artifact);
  // Another question is another status, also within one turn or one second. Of other states only the first one counts there: progress arrives late too, and must not hide a question.
  const asks = state !== undefined && waitingTask(state) ? question(state, words(object(status.message))) : undefined;
  return {
    kind, subject, remoteTaskId, context, stamp, status, state, asks, messages, update, artifact,
    statusMark: subject.status ? eventDigest(json({ state, timestamp: status.timestamp ?? null, turn: stamp === -Infinity ? epoch : null, asks })) : undefined,
    chunkMark: update ? eventDigest(json({ artifact, append: Boolean(subject.append), lastChunk: Boolean(subject.lastChunk), turn: epoch })) : undefined,
    artifactIds: artifactIds(subject),
  };
}

/** The stored rows `applyTaskEvent` needs for this ledger row; an incremental caller loads them first. */
export function touchedKeys(work: ProjectionWork, row: TaskEventRecord): TouchedKeys {
  const read = readRow(work, row);
  return {
    messages: [...new Set(read.messages.map(({ id }) => id))],
    artifacts: read.artifactIds,
    marks: [
      ...(read.statusMark ? [{ kind: "status" as const, digest: read.statusMark }] : []),
      ...(read.chunkMark ? [{ kind: "chunk" as const, digest: read.chunkMark }] : []),
      ...read.artifactIds.map((id) => ({ kind: "artifact" as const, digest: text(id) })),
    ],
  };
}

export function startProjection(task: TaskRecord, agentName: string): ProjectionWork {
  return ProjectionWork.empty({
    localId: task.id, taskId: task.remoteTaskId ?? task.id, tenant: task.tenant,
    agentId: task.agentId, agentName, kind: task.kind === "message" ? "message" : "task",
    state: task.kind === "message" ? "MESSAGE_ONLY" : "TASK_STATE_UNSPECIFIED",
    createdAt: task.createdAt.toISOString(), updatedAt: task.createdAt.toISOString(), referenceLinks: {},
  });
}

/**
 * Applies one ledger row. Full replay and live processing both run this, so they cannot drift apart: replay starts from an
 * empty `work` that holds everything, live processing from the saved state plus the rows named by `touchedKeys`.
 */
export function applyTaskEvent(work: ProjectionWork, task: TaskRecord, row: TaskEventRecord): void {
  if (row.organizationId !== task.organizationId || row.agentId !== task.agentId || row.taskId !== task.id) throw new Error("Projection ledger scope mismatch.");
  const { kind, subject, remoteTaskId, context, stamp, status, state, asks, messages, statusMark, chunkMark, update, artifact } = readRow(work, row);
  if (task.remoteTaskId && remoteTaskId !== task.remoteTaskId) throw new Error("Projection remote identity mismatch.");
  if (subject.tenant !== undefined && subject.tenant !== task.tenant) throw new Error("Projection tenant mismatch.");
  if (task.remoteContextId && subject.contextId && !sameConversation(String(subject.contextId), task.remoteContextId)) throw new Error("Projection context mismatch.");
  const receivedAt = row.receivedAt.toISOString();
  work.received(row, receivedAt);
  const read = context.read as ReadVerdict | undefined;
  const stale = read !== "news" && row.remoteTimestamp !== null && stamp < (work.state.watermark ?? -Infinity) || terminalTask(work.head.state) && state !== undefined && state !== work.head.state;
  // Old snapshots must not replace newer message or artifact content.
  if (stale && kind === "task") return;
  const prompt = object(status.message);
  // Webhooks are delivered late or twice, and without a time nothing says so. An earlier question that arrives once more in this way does not take the
  // place of the one that the agent waits for now. If the agent really went back to it, the next read of the task says so.
  const other = messages.find(({ id }) => id === prompt.messageId && id !== work.state.prompt), known = other && work.message(other.id);
  const mayBeOld = stamp === -Infinity && (read === "overtaken" || !read && ["webhook", "stream"].includes(row.source));
  const earlier = mayBeOld && asks !== undefined && waitingTask(work.head.state) && known?.fromStatus === true && question(state!, known) === asks;
  const accept = statusMark !== undefined && !stale && !earlier && (read === "news" || work.mark("status", statusMark) === undefined);

  // Clocks are settled for the whole event before any message is projected.
  // Where one event has two messages under one ID, of a person and of the agent, the later one is meant.
  const byUser = new Map(messages.map(({ id, message }) => [id, isUser(message.role)]));
  const ofBoth = new Set(messages.flatMap(({ id, message }) => (isUser(message.role) && !byUser.get(id) ? [id] : [])));
  const current = messages.flatMap(({ id, message }) => {
    const user = isUser(message.role), known = work.message(id);
    if (user !== byUser.get(id)) return [];
    // People choose the IDs of their messages, also one that the agent uses for its next question. That question must be seen all the same:
    // it takes the place of their text whatever the clocks say, and no text of theirs takes its place.
    if (user && known?.role === "agent" && known.fromStatus) {
      if (kind === "message") work.state.lastUser = id; // It begins a turn. Without one, an agent that asks the same again would seem to repeat itself.
      if (!known.alsoUser) work.putMessage({ ...known, alsoUser: true });
      return [];
    }
    // Some agents make new IDs whenever they are read. The question that is stored already needs no further copy, neither from the status nor from the history.
    if (read === "repeat" && asks && !user && !known && question(state!, words(message)) === asks) return [];
    const overText = !user && known?.role === "user";
    if (overText && stale) return []; // It arrives late and asks nothing any more.
    // The message of a status that arrives after a newer one is an ordinary message: it is not what the agent asks now.
    const fromStatus = !stale && (prompt.messageId ? prompt.messageId === id : Boolean(status.message) && contentIdentity(prompt) === contentIdentity(message));
    const clock = stamp === -Infinity ? row.receivedAt.getTime() : stamp;
    if (!work.tick(id, clock, (overText || read === "news") && fromStatus)) return [];
    if (user) work.state.turn = id;
    return [{ id, message: { ...message, role: user ? "ROLE_USER" : "ROLE_AGENT", messageId: id }, fromStatus, alsoUser: overText || ofBoth.has(id) }];
  });
  for (const { id, message, fromStatus, alsoUser } of current) {
    // What is stored of another author's message with this ID is not a part of this one.
    const seen = work.message(id)?.role === (isUser(message.role) ? "user" : "agent");
    const next = projectTaskEvent(work.viewOf(seen ? [id] : [], []), json({ message }), receivedAt, id, false);
    const projected = next.messages.find((item) => item.id === id)!;
    // A message that only the agent's loaded history carries is labelled so. One Taskbay already had keeps its provenance, and one
    // that later arrives on a stream, push or command reply was received live after all. Taskbay's own re-reads do not count as live.
    if (!seen && context.historyRefresh === true && !fromStatus) projected.origin = "agent-history";
    else if (seen && projected.origin && row.source !== "reconcile") delete projected.origin;
    if (alsoUser) projected.alsoUser = true;
    if (fromStatus) {
      projected.fromStatus = true;
      if (state) projected.statusState = state;
      // A status update can carry metadata about its message on the event (Google ADK puts `adk_author` there).
      const eventMetadata = ["statusUpdate", "taskStatusUpdate"].includes(kind) ? object(subject.metadata) : {};
      if (Object.keys(eventMetadata).length) projected.metadata = { ...eventMetadata, ...projected.metadata };
      // A status that arrives once more, or late, does not say what the agent asks now.
      if (!isUser(message.role) && (accept || !seen && stateName(String(state)) === stateName(work.head.state))) work.state.prompt = id;
    }
    work.setHead({ ...next, title: work.head.title });
    work.putMessage(projected);
    // While there is no title, no message before this one had a text from a person.
    if (!work.head.title) work.head = { ...work.head, title: titleFrom([projected]) };
  }
  if (kind === "message") return;

  const clean = { ...subject };
  delete clean.history;
  if (statusMark) {
    const cleanStatus = { ...status }; delete cleanStatus.message;
    if (accept) { work.putMark("status", statusMark, true); if (stamp > (work.state.watermark ?? -Infinity)) work.state.watermark = stamp; }
    clean.status = accept ? cleanStatus : {};
  }
  // `snapshot` is the last whole copy seen. `finished` means the final read supplied the artifact: it is whole, so a chunk
  // delivered late must not be appended again.
  const memory = (id: string) => object(work.mark("artifact", text(id))) as { snapshot?: string; finished?: boolean };
  const remember = (id: string, value: { snapshot?: string; finished?: boolean }) => work.putMark("artifact", text(id), json(value));
  if (Array.isArray(subject.artifacts)) {
    clean.artifacts = subject.artifacts.filter((item) => {
      const value = object(item);
      const key = eventDigest(json({ artifact: value, complete: true }));
      const id = String(value.artifactId);
      if (!hasContent(value) && work.artifact(id)?.parts.some((part) => part.value !== "")) return false;
      const known = memory(id);
      remember(id, { snapshot: key, finished: known.finished || context.finalRead === true && hasContent(value) });
      return known.snapshot !== key;
    });
  }
  if (update && chunkMark) {
    const id = String(artifact.artifactId);
    const sources = { ...object(work.mark("chunk", chunkMark)) } as Record<string, number>;
    const occurrence = (sources[row.source] ?? 0) + 1;
    const previousMaximum = Math.max(0, ...Object.values(sources));
    work.putMark("chunk", chunkMark, { ...sources, [row.source]: occurrence });
    const known = memory(id);
    if (subject.append) {
      if (occurrence <= previousMaximum || known.finished) return;
      if (known.snapshot) remember(id, { ...known, snapshot: undefined });
    } else {
      const key = eventDigest(json({ artifact, complete: Boolean(subject.lastChunk) }));
      if (known.snapshot !== key || known.finished) remember(id, { snapshot: key });
      if (known.snapshot === key) return;
      work.removeArtifact(id);
    }
  }
  // Messages were projected above, so this pass only moves the header and the artifacts.
  const next = projectTaskEvent(work.viewOf([], artifactIds(clean)), json({ [kind]: clean }), receivedAt, row.payloadDigest);
  work.setHead(next);
  // An appended chunk numbers its parts from zero; a part ID has to be unique within the assembled artifact.
  for (const item of next.artifacts) work.putArtifact({ ...item, parts: item.parts.map((part, index) => ({ ...part, id: `part-${index}` })) });
}

/** Replays rows in ledger order into a projection that knows everything about the task. */
export function replayTaskLedger(task: TaskRecord, agentName: string, ledger: TaskEventRecord[]): ProjectionWork {
  const work = startProjection(task, agentName);
  for (const row of [...ledger].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.receivedAt.getTime() - b.receivedAt.getTime() || a.id.localeCompare(b.id)))
    applyTaskEvent(work, task, row);
  return work;
}

/** Deterministic from immutable identity and ledger; old content never seeds replay. */
export function reduceTaskLedger(task: TaskRecord, agentName: string, ledger: TaskEventRecord[]): DurableTaskView {
  return replayTaskLedger(task, agentName, ledger).view();
}
