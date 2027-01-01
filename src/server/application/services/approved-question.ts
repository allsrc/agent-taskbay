import type { ThreadMessage } from "../../../shared/task-types";
import { stateName } from "../../../shared/task-view";
import type { JsonValue } from "../../domain/persistence-model";
import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import type { TaskEventRepository, TaskRepository } from "../ports/persistence";
import { eventDigest } from "./event-identity";
import { replayTaskLedger } from "./versioned-task-projection";

export interface QuestionPorts {
  tasks: Pick<TaskRepository, "findById" | "latestPrompt">;
  taskEvents: Pick<TaskEventRepository, "reportedAfter" | "findReportedUntil">;
}

/** What the agent waits for, in its own words. The message ID, the time and metadata are left out: some agents make new ones on every read. */
export const question = (state: string, prompt: Pick<ThreadMessage, "parts"> | undefined) =>
  eventDigest([stateName(state), ...(prompt?.parts ?? []).map(({ kind, value }) => [kind, (value ?? null) as JsonValue])]);

/**
 * Whether the agent waits for the answer to another question than at that moment, also when it asked nothing then. What it asked is read from the
 * ledger, which never changes: the stored message does, when an agent puts new words under the same message ID.
 */
export async function asksSomethingElse({ tasks, taskEvents }: QuestionPorts, organizationId: string, { taskId, askedAt }: ApprovedQuestion): Promise<boolean> {
  const task = await tasks.findById(organizationId, taskId, false);
  if (!task || !waitingTask(task.state) || !await taskEvents.reportedAfter(organizationId, taskId, askedAt)) return false;
  const then = replayTaskLedger(task, "", await taskEvents.findReportedUntil(organizationId, taskId, askedAt)).view();
  const asked = then.messages.filter((message) => message.role === "agent" && message.fromStatus).at(-1);
  return question(then.state, asked) !== question(task.state, await tasks.latestPrompt(task));
}
