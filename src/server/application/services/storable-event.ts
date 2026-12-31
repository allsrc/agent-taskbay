import { createHash } from "node:crypto";
import { MAX_ID_LENGTH, cut, storable } from "../../../shared/storable";
import type { JsonValue } from "../../domain/persistence-model";
import { object } from "./task-projection";

/**
 * An ID from an agent, short enough to store. A longer one keeps its start, and a digest keeps it apart from others like it. The agent does
 * not know the short form, so Taskbay shows such a task and holds its conversation but cannot address it.
 */
export function storedId(id: string): string {
  return id.length <= MAX_ID_LENGTH ? id : `${cut(id, MAX_ID_LENGTH - 65)}~${createHash("sha256").update(id).digest("hex")}`;
}

type Fields = Record<string, unknown>;
const text = (value: unknown, change: (text: string) => string) => (typeof value === "string" ? change(value) : value);
/** The object with these fields changed, where it has them. */
const change = (value: unknown, changes: Record<string, (field: unknown) => unknown>): unknown => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, Object.hasOwn(changes, key) ? changes[key](field) : field]));
};
const each = (convert: (item: unknown) => unknown) => (value: unknown) => (Array.isArray(value) ? value.map(convert) : value);
const id = (value: unknown) => text(value, storedId);

const message = (value: unknown) => change(value, { messageId: id, taskId: id, contextId: id, referenceTaskIds: each(id) });
const artifact = (value: unknown): unknown => change(value, { artifactId: id, artifact });
/** The years that a date column takes in the form dates are written in. */
const [FIRST, LAST] = ["0001-01-01T00:00:00Z", "9999-12-31T23:59:59Z"].map((date) => Date.parse(date));
const status = (value: unknown) => {
  const { timestamp, ...rest } = object(value);
  const at = typeof timestamp === "string" ? Date.parse(timestamp) : NaN;
  const usable = typeof timestamp !== "string" || Number.isNaN(at) || at >= FIRST && at <= LAST;
  return change({ ...rest, ...(timestamp !== undefined && usable ? { timestamp } : {}) },
    { message, state: (state) => text(state, (name) => (name.length > 64 ? "TASK_STATE_UNSPECIFIED" : name)) });
};
const subject = (value: unknown) => change(value, { taskId: id, contextId: id, status, history: each(message), artifacts: each(artifact), artifact });

/** What an agent sent, repaired so that it can always be stored. The content is never judged here. */
export function storableEvent(event: JsonValue): JsonValue {
  const clean = object(storable(event)) as Fields;
  return change(clean, {
    task: (value) => change(subject(value), { id }), message, statusUpdate: subject, taskStatusUpdate: subject, artifactUpdate: subject, taskArtifactUpdate: subject,
  }) as JsonValue;
}

/** The message a person sent, as it is stored beside the answer. */
export const storableMessage = (value: JsonValue): JsonValue => message(storable(value)) as JsonValue;
