import type { Tone } from "./tone";
import { MESSAGE_ONLY_STATE, type TaskBucket, type ThreadMessage, type TrackedTask } from "./task-types";

const bare = (state: string) => state.replace("TASK_STATE_", "");

/** Upper-case wire name without the `TASK_STATE_` prefix, e.g. INPUT_REQUIRED. */
export const stateName = (state: string) => bare(state);

export const STATE_TONE: Record<string, Tone> = {
  SUBMITTED: "neutral",
  WORKING: "brand",
  INPUT_REQUIRED: "warning",
  AUTH_REQUIRED: "info",
  COMPLETED: "success",
  FAILED: "danger",
  CANCELED: "neutral",
  REJECTED: "danger",
  MESSAGE_ONLY: "neutral",
};

/** Sentence-case label for a wire state, e.g. INPUT_REQUIRED becomes "Input required". */
export const stateLabel = (state: string) => {
  const name = bare(state);
  if (name === "MESSAGE_ONLY") return "Message";
  const text = name.toLowerCase().replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export function firstText(messages: ThreadMessage[], role?: ThreadMessage["role"]): string | undefined {
  for (const message of messages) {
    if (role && message.role !== role) continue;
    const part = message.parts.find((candidate) => candidate.kind === "text" && String(candidate.value).trim());
    if (part) return String(part.value).trim();
  }
  return undefined;
}

/** Names a task that has no title of its own: "Task" and the start of the ID the agent gave it. */
export const untitledTask = (taskId: string) => `Task ${taskId.slice(0, 8)}`;

/**
 * The one name of a task on every screen: its stored title, else what a person first wrote, else a short form of its ID. Never the
 * agent's words or its name: they would name every task of an agent alike, or change with what it says.
 */
export function taskTitle(task: Pick<TrackedTask, "title" | "messages" | "taskId">, max = 60): string {
  const text = task.title?.trim() || firstText(task.messages, "user") || untitledTask(task.taskId);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export const isActiveState = (state: string) =>
  ["SUBMITTED", "WORKING", "INPUT_REQUIRED", "AUTH_REQUIRED"].includes(bare(state));
export const needsYou = (state: string) => ["INPUT_REQUIRED", "AUTH_REQUIRED"].includes(bare(state));

export function taskBucket(state: string): TaskBucket {
  if (state === MESSAGE_ONLY_STATE) return "replies";
  const name = bare(state);
  if (needsYou(name)) return "needs-input";
  if (name === "COMPLETED") return "completed";
  if (["FAILED", "CANCELED", "REJECTED"].includes(name)) return "failed";
  return "in-progress";
}

export function referencesOf(task: TrackedTask): string[] {
  return [...new Set(task.messages.flatMap((message) => message.referenceTaskIds ?? []))];
}
