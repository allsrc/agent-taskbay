import type { AgentQuestion } from "../../../shared/decision-types";
import { STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "../../../shared/structured-form";
import type { ThreadMessage } from "../../../shared/task-types";
import { openRequest, type DecisionRequestRecord, type DecisionRevisionRecord } from "../../domain/decision-model";
import { waitingTask } from "../../domain/task-state";
import { asksSomethingElse, question, type QuestionPorts } from "./approved-question";

/** What a person reads of a question: its text, or else the name of the form that it asks to fill in. */
function inWords({ parts }: ThreadMessage): string | null {
  const texts = parts.filter(({ kind }) => kind === "text").map(({ value }) => String(value ?? "").trim()).filter(Boolean);
  return texts.join("\n\n") || (parseFormDefinition(parts.find(({ mediaType }) => mediaType === STRUCTURED_FORM_MEDIA_TYPE)?.value)?.title ?? null);
}

/**
 * What the agent asks now, for somebody who decides about this version of a person's text, while that can still be decided. A request of the agent is
 * itself its question. The approval page and a card in a chat both show this, and a press in the chat is decided against it.
 */
export async function shownQuestion(ports: QuestionPorts, request: DecisionRequestRecord, written: Pick<DecisionRevisionRecord, "createdAt">, now: Date): Promise<AgentQuestion | undefined> {
  const { organizationId, taskId } = request;
  if (request.requesterUserId === null || !openRequest(request, now)) return undefined;
  const task = await ports.tasks.findById(organizationId, taskId, false);
  if (!task) return undefined;
  const waiting = waitingTask(task.state), prompt = waiting ? await ports.tasks.latestPrompt(task) : undefined;
  return { mark: question(task.state, prompt), waiting, text: prompt ? inWords(prompt) : null, other: await asksSomethingElse(ports, organizationId, { taskId, askedAt: written.createdAt }) };
}
