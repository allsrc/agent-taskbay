import type { AgentQuestion } from "../../../shared/decision-types";
import { STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import { asksSomethingElse, question, type QuestionPorts } from "./approved-question";

/** What a person reads of a question: its text, and the name of a form that it asks to fill in. */
const inWords = ({ parts }: ThreadMessage) => parts.flatMap(({ kind, mediaType, value }) => (kind === "text" ? [String(value ?? "").trim()]
  : mediaType === STRUCTURED_FORM_MEDIA_TYPE ? [parseFormDefinition(value)?.title ?? ""] : [])).filter(Boolean).join("\n\n");

/** What the agent of a task asks now, for somebody who decides about a text that a person wrote for it at `askedAt`. */
export async function shownQuestion(ports: QuestionPorts, organizationId: string, written: ApprovedQuestion): Promise<AgentQuestion | undefined> {
  const task = await ports.tasks.findById(organizationId, written.taskId, false);
  if (!task) return undefined;
  const waiting = waitingTask(task.state), prompt = waiting ? await ports.tasks.latestPrompt(task) : undefined;
  return { mark: question(task.state, prompt), waiting, text: (prompt && inWords(prompt)) || null, other: await asksSomethingElse(ports, organizationId, written) };
}
