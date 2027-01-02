import type { AgentQuestion } from "../../../shared/decision-types";
import { STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import { asksSomethingElse, question, type QuestionPorts } from "./approved-question";

/** What a person reads of a question: its text, or else the name of the form that it asks to fill in. */
function inWords({ parts }: ThreadMessage): string | null {
  const texts = parts.filter(({ kind }) => kind === "text").map(({ value }) => String(value ?? "").trim()).filter(Boolean);
  return texts.join("\n\n") || (parseFormDefinition(parts.find(({ mediaType }) => mediaType === STRUCTURED_FORM_MEDIA_TYPE)?.value)?.title ?? null);
}

/** What the agent of a task asks now, for somebody who decides about a text that a person wrote for it at `askedAt`. */
export async function shownQuestion(ports: QuestionPorts, organizationId: string, written: ApprovedQuestion): Promise<AgentQuestion | undefined> {
  const task = await ports.tasks.findById(organizationId, written.taskId, false);
  if (!task) return undefined;
  const waiting = waitingTask(task.state), prompt = waiting ? await ports.tasks.latestPrompt(task) : undefined;
  return { mark: question(task.state, prompt), waiting, text: prompt ? inWords(prompt) : null, other: await asksSomethingElse(ports, organizationId, written) };
}
