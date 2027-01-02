import { extractMessages, normalizeParts } from "../../../shared/content";
import { stateName } from "../../../shared/task-view";
import type { JsonValue, TaskRecord } from "../../domain/persistence-model";
import { waitingTask } from "../../domain/task-state";
import type { TaskCommandRepository, TaskEventRepository, TaskRepository } from "../ports/persistence";
import type { ReadVerdict } from "../ports/projection";
import { eventSubject, isUser, object, question } from "./task-projection";

type Prompts = Pick<TaskRepository, "latestPrompt">;
/** What a read shows. `asked` is its question, if the agent waits for an answer and its status says for which. `at` is the agent's own time. */
function shown(event: JsonValue) {
  const status = object(eventSubject(event).subject.status), state = String(status.state);
  const [message] = waitingTask(state) ? extractMessages({ status }) : [];
  return { state, asked: message && !isUser(message.role) ? { id: message.messageId, parts: normalizeParts(message.parts) } : undefined, at: Date.parse(String(status.timestamp)) };
}
const wholeSecond = (moment: number) => Math.floor(moment / 1000) * 1000;

/**
 * What a read is worth when nothing was stored since it began, so that it shows what the agent wants now. Its time may not say so: some agents give
 * none, or whole seconds in which something else happened too. Neither may its words: the agent can ask the same as it did earlier.
 * A task that is only `listed` can lack its question, so it never brings news.
 */
export async function judgeRead({ tasks, commands }: { tasks: Prompts; commands: Pick<TaskCommandRepository, "sentSince"> },
  task: TaskRecord, event: JsonValue, listed: boolean): Promise<ReadVerdict | undefined> {
  const read = shown(event), sameState = stateName(read.state) === stateName(task.state);
  const prompt = sameState && read.asked ? await tasks.latestPrompt(task) : undefined;
  if (prompt && question(read.state, read.asked) === question(task.state, prompt))
    return read.asked!.id && read.asked!.id !== prompt.id && !await commands.sentSince(task.id, new Date(prompt.timestamp), { orLeaving: true }) ? "repeat" : undefined;
  if (listed || sameState && !read.asked) return undefined;
  const stored = task.remoteUpdatedAt?.getTime();
  return Number.isNaN(read.at) || stored === undefined || read.at === stored || read.at === wholeSecond(stored) ? "news" : undefined;
}

/**
 * Whether the agent said nothing new in a read of this task that began at `readAt` and is thrown away. So what is stored is what it wants now:
 * - it shows the same state as what is stored, and the same question if it waits for an answer. Only its time differs, say in whole seconds;
 * - or what is stored arrived while the agent was read, and the read asks nothing, or is older by the agent's own time.
 * A question that only the read shows would otherwise be missed until the next one.
 */
export async function agreesWithStored({ tasks, taskEvents }: { tasks: Prompts; taskEvents: Pick<TaskEventRepository, "reportedAfter"> },
  task: TaskRecord, event: JsonValue, readAt: Date): Promise<boolean> {
  const read = shown(event), asks = waitingTask(read.state);
  if (question(read.state, read.asked) === question(task.state, asks ? await tasks.latestPrompt(task) : undefined)) return true;
  const older = task.remoteUpdatedAt && read.at < wholeSecond(task.remoteUpdatedAt.getTime());
  return (!asks || Boolean(older)) && taskEvents.reportedAfter(task.organizationId, task.id, readAt);
}
