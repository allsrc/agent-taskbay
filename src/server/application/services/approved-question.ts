import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import type { ProposedAction } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import type { DecisionPorts } from "../ports/decisions";
import { eventDigest } from "./event-identity";
import { question } from "./task-projection";
import { replayTaskLedger } from "./versioned-task-projection";
export { question } from "./task-projection";

export type QuestionPorts = DecisionPorts["questions"];

/**
 * Whether the agent waits for the answer to another question than at that moment, also when it asked nothing then. What it asked is read from the
 * ledger, which never changes: the stored message does, when an agent puts new words under the same message ID.
 */
export async function asksSomethingElse({ tasks, taskEvents }: QuestionPorts, organizationId: string, { taskId, askedAt, shown }: ApprovedQuestion): Promise<boolean> {
  const task = await tasks.findById(organizationId, taskId, false);
  if (!task || !waitingTask(task.state)) return false;
  if (shown) return shown !== question(task.state, await tasks.latestPrompt(task));
  if (!await taskEvents.reportedAfter(organizationId, taskId, askedAt)) return false;
  const then = replayTaskLedger(task, "", await taskEvents.findReportedUntil(organizationId, taskId, askedAt));
  const asked = then.state.prompt === null ? undefined : then.message(then.state.prompt);
  return question(then.head.state, asked) !== question(task.state, await tasks.latestPrompt(task));
}

/** Whether a question of the agent asks to fill in this form. The order of the form's keys does not matter: a database keeps none. */
export const asksForForm = (prompt: Pick<ThreadMessage, "parts"> | undefined, form: JsonValue) => Boolean(prompt?.parts.some(({ mediaType, value }) =>
  mediaType === STRUCTURED_FORM_MEDIA_TYPE && eventDigest((value ?? null) as JsonValue) === eventDigest(form)));

/** Whether the agent waits for something else than the form that a person's proposal fills in. Other values in that form are no answer then either. */
export async function asksForOtherForm({ tasks }: QuestionPorts, organizationId: string, taskId: string, action: ProposedAction): Promise<boolean> {
  if (action.kind !== "send_data") return false;
  const task = await tasks.findById(organizationId, taskId, false);
  return task !== undefined && waitingTask(task.state) && !asksForForm(await tasks.latestPrompt(task), action.form);
}
