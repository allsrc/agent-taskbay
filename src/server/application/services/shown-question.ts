import type { AgentQuestion } from "../../../shared/decision-types";
import { STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import type { ProposedAction } from "../../domain/decision-model";
import { waitingTask } from "../../domain/task-state";
import type { ApprovedQuestion } from "../ports/approval-gate";
import { asksForOtherForm, asksSomethingElse, question, type QuestionPorts } from "./approved-question";

/** What a person reads of a question: its text, the name of its form, and whether there is more, which only the task shows. */
function inWords(parts: ThreadMessage["parts"]): Pick<AgentQuestion, "text" | "form" | "more"> {
  const texts = parts.filter(({ kind }) => kind === "text").map(({ value }) => String(value ?? "").trim()).filter(Boolean);
  const named = parts.find(({ mediaType }) => mediaType === STRUCTURED_FORM_MEDIA_TYPE), form = parseFormDefinition(named?.value)?.title;
  const more = parts.some((part) => part.kind !== "text" && !(form && part === named));
  return { text: texts.join("\n\n") || null, ...(form ? { form } : {}), ...(more ? { more } : {}) };
}

/** What the agent of a task asks now, for somebody who decides about an action that a person wrote for it at `askedAt`. */
export async function shownQuestion(ports: QuestionPorts, organizationId: string, written: ApprovedQuestion, action: ProposedAction): Promise<AgentQuestion | undefined> {
  const task = await ports.tasks.findById(organizationId, written.taskId, false);
  if (!task) return undefined;
  const waiting = waitingTask(task.state), prompt = waiting ? await ports.tasks.latestPrompt(task) : undefined;
  return { mark: question(task.state, prompt), waiting, ...inWords(prompt?.parts ?? []), other: await asksSomethingElse(ports, organizationId, written),
    ...(await asksForOtherForm(ports, organizationId, written.taskId, action) ? { otherForm: true } : {}) };
}
