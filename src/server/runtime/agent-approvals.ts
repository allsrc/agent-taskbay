import type { EntityManager } from "@mikro-orm/core";
import { stateName } from "../../shared/task-view";
import type { TaskRecord } from "../domain/persistence-model";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import type { DecisionRepository } from "../application/ports/decisions";
import type { ProposedAction } from "../domain/decision-model";
import { AGENT_KEY, DecisionError, DecisionService, actionDigest, validateAction } from "../application/services/decisions";
import { eventDigest } from "../application/services/event-identity";
import { findAgentApprovalRequest, type AskingTask } from "../application/services/agent-approval";
import { asksSomethingElse } from "../application/services/approved-question";
import { APPROVAL_REQUEST_EXTENSION_URI } from "../../shared/extensions/uris";
import type { Access } from "../application/ports/access";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { decisionPorts } from "./decisions";

type Repositories = ReturnType<typeof createPersistenceRepositories>;

/**
 * Runs inside the observation transaction. When an agent that advertises the approval-request extension sends one in its
 * latest INPUT_REQUIRED message, a pending decision request is opened (idempotently, keyed by task and message). Content is
 * validated before any write, so a refusal never disturbs the observation; only infrastructure failures propagate.
 */
export async function openAgentApprovalIfRequested(transaction: EntityManager, access: Access, organizationId: string, view: AskingTask & { localId: string; agentId: string }, store?: ArtifactStore) {
  const found = findAgentApprovalRequest(view);
  if (!found) return;
  const repositories = createPersistenceRepositories(transaction, access);
  const snapshot = await repositories.agents.findLatestCardSnapshot(view.agentId);
  const card = snapshot?.normalizedCardJson as { capabilities?: { extensions?: Array<{ uri?: unknown }> } } | undefined;
  if (!card?.capabilities?.extensions?.some((extension) => extension.uri === APPROVAL_REQUEST_EXTENSION_URI)) return;
  const ports = decisionPorts(transaction, access, store);
  // A key has at most 255 characters. A message ID that does not fit is replaced by its digest, or the request would never open.
  const messageId = found.messageId.length > 195 ? eventDigest(found.messageId) : found.messageId;
  // The key names the message and the exact content, so an agent that changes what it asks gets a new request (which supersedes the old one), never a mutation of an existing one.
  const requestKey = `${AGENT_KEY}${view.localId}:${messageId}:${actionDigest(found.request.action).slice(0, 16)}`;
  try {
    if (await repeatsItself(ports.decisions, repositories, organizationId, view.localId, requestKey, found.request.action)) return;
    await new DecisionService({ run: (_actor, work) => work(ports) }).openFromAgent(ports, { organizationId, taskId: view.localId, requestKey,
      title: found.request.title, summary: found.request.summary, risk: found.request.risk, action: found.request.action, lifetimeMs: found.request.lifetimeMs });
  } catch (error) {
    // An invalid or conflicting request stays ordinary message content; it must not abort the observation.
    if (!(error instanceof DecisionError)) throw error;
  }
}

/** The same for what the agent asks now on a stored task. Only its newest question can ask for an approval, so the rest of the content stays unread. */
export async function openApprovalAskedFor(transaction: EntityManager, access: Access, task: TaskRecord, store?: ArtifactStore) {
  if (stateName(task.state) !== "INPUT_REQUIRED") return;
  const prompt = await createPersistenceRepositories(transaction, access).tasks.latestPrompt(task);
  if (prompt) await openAgentApprovalIfRequested(transaction, access, task.organizationId, { localId: task.id, agentId: task.agentId, kind: task.kind, state: task.state, messages: [prompt] }, store);
}

/**
 * Looks at the question of a task once more, after a message for it was settled by something else than an answer of this task. While the message was
 * on its way, the same question in the same words was the same request. Now it is a new one.
 */
export async function lookAgain(transaction: EntityManager, access: Access, organizationId: string, taskId: string, store?: ArtifactStore) {
  const { tasks } = createPersistenceRepositories(transaction, access);
  const known = await tasks.findById(organizationId, taskId, false);
  // What arrives about the task meanwhile waits for this lock, so an older question never takes the place of a newer one.
  if (known) await openApprovalAskedFor(transaction, access, await tasks.getOrCreate(known, false), store);
}

/**
 * Whether the agent asks for its newest request once more. Most agents keep the ID of the message that asks, and the key says it. Some make a
 * new one whenever they are read. Then the same question is the same request, whatever became of it, or nobody could ever decide one: each
 * read would replace it. Once a message for the task was sent, the agent may ask the same again and mean it, so that is a new request.
 */
async function repeatsItself(decisions: DecisionRepository, repositories: Repositories, organizationId: string, taskId: string, requestKey: string, action: ProposedAction) {
  const newest = await decisions.newestFromAgent(organizationId, taskId);
  if (!newest || newest.requestKey === requestKey) return newest !== undefined;
  // The title, the summary and the risk are a part of the question. The action is too, but it is at hand, and the question has to be read from the ledger.
  const [first] = await decisions.revisions(organizationId, newest.id);
  return first?.digest === actionDigest(validateAction(action)) && !await repositories.commands.sentSince(taskId, newest.createdAt) &&
    !await asksSomethingElse(repositories, organizationId, { taskId, askedAt: newest.createdAt });
}
