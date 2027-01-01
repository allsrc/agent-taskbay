import { normalizeParts } from "../../../shared/content";
import type { JsonValue, TaskRecord } from "../../domain/persistence-model";
import { waitingTask } from "../../domain/task-state";
import { question, type QuestionPorts } from "./approved-question";
import { eventSubject, object } from "./task-projection";

/**
 * Whether the agent said nothing new in a read of this task that began at `readAt` and is thrown away. So what is stored is what it wants now:
 * - it shows the same state as what is stored, and the same question if it waits for an answer. Only its time differs, say in whole seconds;
 * - or what is stored arrived while the agent was read, and the read asks nothing, or is older by the agent's own time.
 * A question that only the read shows would otherwise be missed until the next one.
 */
export async function agreesWithStored({ tasks, taskEvents }: { tasks: Pick<QuestionPorts["tasks"], "latestPrompt">; taskEvents: Pick<QuestionPorts["taskEvents"], "reportedAfter"> },
  task: TaskRecord, event: JsonValue, readAt: Date): Promise<boolean> {
  const status = object(eventSubject(event).subject.status);
  const state = String(status.state), asks = waitingTask(state);
  const shown = question(state, asks ? { parts: normalizeParts(object(status.message).parts) } : undefined);
  if (shown === question(task.state, asks ? await tasks.latestPrompt(task) : undefined)) return true;
  const older = task.remoteUpdatedAt && Date.parse(String(status.timestamp)) < Math.floor(task.remoteUpdatedAt.getTime() / 1000) * 1000;
  return (!asks || Boolean(older)) && taskEvents.reportedAfter(task.organizationId, task.id, readAt);
}
