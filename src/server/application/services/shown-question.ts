import type { AgentQuestion } from "../../../shared/decision-types";
import { STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import { openRequest, type DecisionRequestRecord, type DecisionRevisionRecord } from "../../domain/decision-model";
import { waitingTask } from "../../domain/task-state";
import { asksForOtherForm, asksSomethingElse, question, type QuestionPorts } from "./approved-question";

/** What a person reads of a question: its text, the name of its form, and whether there is more, which only the task shows. */
function inWords(parts: ThreadMessage["parts"]): Pick<AgentQuestion, "text" | "form" | "more"> {
  const texts = parts.filter(({ kind }) => kind === "text").map(({ value }) => String(value ?? "").trim()).filter(Boolean);
  const named = parts.find(({ mediaType }) => mediaType === STRUCTURED_FORM_MEDIA_TYPE), form = parseFormDefinition(named?.value)?.title;
  const more = parts.some((part) => part.kind !== "text" && !(form && part === named));
  return { text: texts.join("\n\n") || null, ...(form ? { form } : {}), ...(more ? { more } : {}) };
}

/**
 * What the agent asks now, for somebody who decides about this version of a person's proposal, while that can still be decided. A request of the agent is
 * itself its question. The approval page and a card in a chat both show this, and a press in the chat is decided against it.
 */
export async function shownQuestion(ports: QuestionPorts, request: DecisionRequestRecord, written: Pick<DecisionRevisionRecord, "createdAt" | "action">, now: Date): Promise<AgentQuestion | undefined> {
  const { organizationId, taskId } = request;
  if (request.requesterUserId === null || !openRequest(request, now)) return undefined;
  const task = await ports.tasks.findById(organizationId, taskId, false);
  if (!task) return undefined;
  const waiting = waitingTask(task.state), prompt = waiting ? await ports.tasks.latestPrompt(task) : undefined;
  return { mark: question(task.state, prompt), waiting, ...inWords(prompt?.parts ?? []), other: await asksSomethingElse(ports, organizationId, { taskId, askedAt: written.createdAt }),
    ...(await asksForOtherForm(ports, organizationId, taskId, written.action) ? { otherForm: true } : {}) };
}
