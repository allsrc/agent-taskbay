import { assembleArtifacts, extractMessages, normalizeParts } from "../../../shared/content";
import { cut } from "../../../shared/storable";
import type { DurableTaskView, ThreadMessage } from "../../../shared/task-types";
import { firstText, stateName } from "../../../shared/task-view";
import type { JsonValue } from "../../domain/persistence-model";
import { eventDigest } from "./event-identity";

export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export const isUser = (role: unknown) => ["user", "ROLE_USER"].includes(String(role));

export function eventSubject(event: JsonValue) {
  const value = object(event);
  for (const key of ["task", "statusUpdate", "taskStatusUpdate", "artifactUpdate", "taskArtifactUpdate", "message"]) {
    if (value[key]) {
      const subject = object(value[key]);
      return { kind: key, subject, remoteTaskId: String(key === "task" ? subject.id ?? "" : subject.taskId ?? "") };
    }
  }
  throw new Error("Unsupported task observation.");
}

/**
 * A mark of what the agent waits for, made of its own words and files. The message ID, the time and metadata are left out: some agents make new ones on
 * every read. The media type and the file name count. One makes an approval request of a piece of data, the other says which file a link leads to.
 */
export const question = (state: string, prompt: Pick<ThreadMessage, "parts"> | undefined) =>
  eventDigest([stateName(state), ...(prompt?.parts ?? []).map(({ kind, value, mediaType, filename }) => [kind, (value ?? null) as JsonValue, mediaType, filename ?? null])]);

/** The title that is stored: what a person first wrote, as `taskTitle` reads it from the messages. One with only files or form values names nothing. */
export function titleFrom(messages: ThreadMessage[]): string | undefined {
  const text = firstText(messages, "user");
  return text && cut(text, 500);
}

export function projectTaskEvent(base: DurableTaskView, event: JsonValue, receivedAt: string, eventKey: string, acceptStatus = true): DurableTaskView {
  const { subject, kind } = eventSubject(event);
  const status = object(subject.status);
  const messages = new Map(base.messages.map((message) => [message.id, message]));
  const statusMessageId = object(status.message).messageId;
  const statusMetadata = ["statusUpdate", "taskStatusUpdate"].includes(kind) ? object(subject.metadata) : object(status.metadata);
  for (const [index, raw] of extractMessages(event).entries()) {
    const id = String(raw.messageId || `${eventKey}:message:${index}`);
    const known = messages.get(id);
    const fromStatus = known?.fromStatus || (statusMessageId !== undefined && statusMessageId === raw.messageId);
    const metadata = {
      ...object(known?.metadata),
      ...(fromStatus ? statusMetadata : {}),
      ...object(raw.metadata),
    };
    const message: ThreadMessage = {
      id, role: isUser(raw.role) ? "user" : "agent",
      parts: normalizeParts(raw.parts), timestamp: known?.timestamp ?? receivedAt,
      contextId: typeof raw.contextId === "string" ? raw.contextId : base.contextId,
      taskId: base.taskId,
      metadata: Object.keys(metadata).length ? metadata : undefined,
      referenceTaskIds: Array.isArray(raw.referenceTaskIds) ? raw.referenceTaskIds.map(String) : undefined,
      fromStatus,
      statusState: statusMessageId !== undefined && statusMessageId === raw.messageId && typeof status.state === "string" ? status.state : known?.statusState,
      ...(known?.origin ? { origin: known.origin } : {}), ...(known?.alsoUser ? { alsoUser: true } : {}),
    };
    messages.set(id, message);
  }
  const seededArtifacts = base.artifacts.map((artifact) => ({ artifactUpdate: {
    artifact: { ...artifact, parts: artifact.parts.map((part) => ({
      [part.kind === "text" ? "text" : part.kind === "data" ? "data" : "url"]: part.value,
      mediaType: part.mediaType, filename: part.filename, metadata: part.metadata,
    })) }, lastChunk: artifact.complete,
  } }));
  const touchesArtifact = kind.includes("Artifact") || kind === "artifactUpdate" || Array.isArray(subject.artifacts);
  const artifacts = touchesArtifact ? assembleArtifacts([...seededArtifacts, event]).map((artifact) => {
    const previous = base.artifacts.find((item) => item.artifactId === artifact.artifactId);
    return { ...artifact, updateCount: artifact.updateCount - (previous ? 1 : 0) + (previous?.updateCount ?? 0) };
  }) : base.artifacts;
  const nextState = acceptStatus && typeof status.state === "string" ? status.state : base.state;
  const transitions = [...(base.transitions ?? [])];
  if (nextState !== base.state || !transitions.length && kind === "task") {
    transitions.push({ state: nextState, timestamp: typeof status.timestamp === "string" ? status.timestamp : receivedAt });
  }
  return {
    ...base, contextId: typeof subject.contextId === "string" && subject.contextId ? subject.contextId : base.contextId,
    state: nextState, transitions, messages: [...messages.values()], artifacts, updatedAt: receivedAt,
    title: base.title || titleFrom([...messages.values()]),
  };
}
