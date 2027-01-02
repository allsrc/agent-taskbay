import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import type { TaskEventRepository, TaskRepository } from "../ports/persistence";
import { question } from "./task-projection";
import { replayTaskLedger } from "./versioned-task-projection";
export { question } from "./task-projection";

export interface QuestionPorts {
  tasks: Pick<TaskRepository, "findById" | "latestPrompt">;
  taskEvents: Pick<TaskEventRepository, "reportedAfter" | "findReportedUntil">;
}

/**
 * Whether the agent waits for the answer to another question than at that moment, also when it asked nothing then. What it asked is read from the
 * ledger, which never changes: the stored message does, when an agent puts new words under the same message ID.
 */
export async function asksSomethingElse({ tasks, taskEvents }: QuestionPorts, organizationId: string, { taskId, askedAt }: ApprovedQuestion): Promise<boolean> {
  const task = await tasks.findById(organizationId, taskId, false);
  if (!task || !waitingTask(task.state) || !await taskEvents.reportedAfter(organizationId, taskId, askedAt)) return false;
  const then = replayTaskLedger(task, "", await taskEvents.findReportedUntil(organizationId, taskId, askedAt));
  const asked = then.state.prompt === null ? undefined : then.message(then.state.prompt);
  return question(then.head.state, asked) !== question(task.state, await tasks.latestPrompt(task));
}
