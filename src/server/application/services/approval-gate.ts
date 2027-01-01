import type { DecisionRequestRecord } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { barReason, involvement, type BarReason, type Contributor } from "../../domain/review-rule";
import { NOTHING_TO_READ, type ApprovalBlock } from "../../../shared/approval-block";
import type { ReviewerStanding } from "../../../shared/decision-types";
import type { InboxBlock } from "../../../shared/inbox-types";
import type { Access, PersonAccess } from "../ports/access";
import type { ApprovalGate, HeldTask, LostAnswer, SendTarget, WaitingApproval } from "../ports/approval-gate";
import type { PersonActor } from "../ports/actor";
import type { DecisionRepository } from "../ports/decisions";
import { storedId } from "./storable-event";

const id = (value: JsonValue | undefined) => (typeof value === "string" && value ? value : null);

/** What a message can reach, read from the parameters that are stored and later sent. The only place that reads a target from a message. */
export function sendTarget(params: Record<string, JsonValue>): SendTarget {
  const contextId = id(params.contextId);
  return { taskId: id(params.taskId), contextId: contextId && storedId(contextId),
    referenceTaskIds: Array.isArray(params.referenceTaskIds) ? params.referenceTaskIds.filter((value): value is string => typeof value === "string") : [] };
}

const BLOCK_TEXT: Record<ApprovalBlock["kind"], string> = {
  approval_open: "This conversation is waiting for an approval. Decide or reject it, cancel the task, or start a new conversation.",
  approval_unanswered: "The agent asked for an approval and still waits for an answer. You had a part in this work, so someone else must answer.",
  approval_unknown: "Taskbay did not get the agent's answer to your last message here, so it cannot tell whether the agent asked for an approval.",
};
const whatHelps = (readAgain?: boolean) => (readAgain ? "Look again in a minute, ask someone else to look, or start a new conversation." : NOTHING_TO_READ);
export const blockText = ({ kind, readAgain }: Pick<ApprovalBlock, "kind" | "readAgain">) => (kind === "approval_unknown" ? `${BLOCK_TEXT[kind]} ${whatHelps(readAgain)}` : BLOCK_TEXT[kind]);
/** The same for a message that waited behind the one whose answer was lost. */
export const heldBehindLost = ({ readAgain }: LostAnswer) =>
  `Not sent: Taskbay did not get the agent's answer to your message before this one, so it cannot tell whether the agent asked for an approval. ${whatHelps(readAgain)}`;

/**
 * Why this person may not send to the target now, or null. While an approval is open nobody may (D7). When the agent asked for one and
 * did not get it, the people who caused the work may not answer in its place (D13), unless the installation lets people review their own work.
 * When its answer to this person was lost, it may have asked too: they wait until Taskbay knows.
 */
export async function sendBlock({ gate, access }: { gate: ApprovalGate; access: PersonAccess }, selfReview: boolean, agentId: string, target: SendTarget, now: Date): Promise<ApprovalBlock | null> {
  const { organizationId, userId } = access.actor;
  const block = (kind: ApprovalBlock["kind"], found: WaitingApproval[]): ApprovalBlock => {
    // Someone may send here without being allowed to read every task in the conversation. Then they learn only that there is a request.
    const readable = found.filter((request) => access.allows(request.agentId, "read", request.skillId));
    return { kind, hidden: found.length - readable.length, requests: readable.map(({ id, taskId, title, status, expiresAt }) => ({ id, taskId, title, status, expiresAt: expiresAt.toISOString() })) };
  };
  const open = await gate.blocking(organizationId, agentId, target, now);
  if (open.length) return block("approval_open", open);
  if (selfReview) return null;
  const unanswered = await gate.unanswered(organizationId, agentId, target);
  const contributors = unanswered.length ? await gate.contributors(organizationId, unanswered.map((request) => request.taskId)) : new Map<string, Contributor[]>();
  const own = unanswered.filter((request) => contributors.get(request.taskId)?.some((contributor) => contributor.userId === userId));
  if (own.length) return block("approval_unanswered", own);
  const lost = await gate.unconfirmed(organizationId, agentId, target, userId);
  return lost ? { ...block("approval_unknown", []), readAgain: lost.readAgain } : null;
}

/** `sendBlock` for an answer to one of many waiting tasks, from what the gate found for all of them. */
export function answerBlock(held: HeldTask | undefined, contributes: (taskId: string) => boolean, unknown: boolean, selfReview: boolean): ApprovalBlock["kind"] | null {
  if (held?.open) return "approval_open";
  if (selfReview) return null;
  return held?.asked.some(contributes) ? "approval_unanswered" : unknown ? "approval_unknown" : null;
}

export interface Involvement {
  /** The part a person had in the work a request is about. */
  part(request: DecisionRequestRecord, userId: string): BarReason | null;
  contributors(taskId: string): readonly Contributor[];
}

/** Who had which part in the work under review, for one request or a page of them, and in the work on other tasks: two queries either way. */
export async function loadInvolvement(ports: { gate: Pick<ApprovalGate, "contributors">; requests: Pick<DecisionRepository, "currentAuthors"> },
  organizationId: string, requests: readonly DecisionRequestRecord[], otherTaskIds: readonly string[] = []): Promise<Involvement> {
  const authors = await ports.requests.currentAuthors(organizationId, requests.map((request) => request.id));
  const contributors = await ports.gate.contributors(organizationId, [...new Set([...requests.map((request) => request.taskId), ...otherTaskIds])]);
  const of = (taskId: string) => contributors.get(taskId) ?? [];
  return { contributors: of, part: (request, userId) => involvement(userId, { requesterUserId: request.requesterUserId, authorUserId: authors.get(request.id) ?? null }, of(request.taskId)) };
}

/** Why someone else must decide this request, under the rule of this installation. */
export const barFor = (request: DecisionRequestRecord, part: BarReason | null, selfReview: boolean) =>
  barReason(part, { selfReview, separationOfDuties: request.policy.separationOfDuties });

/**
 * Of the tasks under review, those whose approved text this person may also change. The text reaches the whole conversation, where it can pass
 * for the answer to another task. So nobody writes it who caused work there that waits for an approval, or whose last message there got no
 * answer: a chat message of theirs is held too. What they had to do with the task itself is for `barFor`.
 */
export async function loadEditable(gate: Pick<ApprovalGate, "holding" | "unconfirmedTasks" | "contributors">, organizationId: string, taskIds: readonly string[], userId: string, now: Date): Promise<ReadonlySet<string>> {
  const held = await gate.holding(organizationId, taskIds, now);
  const lost = await gate.unconfirmedTasks(organizationId, taskIds, userId);
  const others = (taskId: string) => held.get(taskId)?.asked.filter((id) => id !== taskId) ?? [];
  const contributors = await gate.contributors(organizationId, [...new Set(taskIds.flatMap(others))]);
  return new Set(taskIds.filter((taskId) => !lost.has(taskId) && !others(taskId).some((id) => contributors.get(id)?.some((contributor) => contributor.userId === userId))));
}

/** Why someone cannot settle a request that is open and has not run out: decide it, or write the new version that a reviewer asked for. */
export function requestBlock(request: DecisionRequestRecord, { access, barred }: { access: Access; barred: BarReason | null }): Extract<InboxBlock, "read_only" | "barred" | "assigned"> | null {
  if (!access.allows(request.agentId, "operate", request.skillId)) return "read_only";
  // Everyone who may operate the agent may write the new version, whoever caused the work included. Someone else then decides it.
  if (request.status === "changes_requested") return null;
  if (barred) return "barred";
  const { actor } = access;
  const assignedToOther = request.assignedMembershipId !== null && !(actor.kind === "person" && (actor.membershipId === request.assignedMembershipId || actor.role === "admin"));
  return assignedToOther ? "assigned" : null;
}

/** What a person may do with a request now. `decide` enforces the same rules. */
export function reviewerStanding(request: DecisionRequestRecord, reader: { actor: PersonActor; mayOperate: boolean; part: BarReason | null; likely?: boolean; editable: boolean; selfReview: boolean; now: Date }): ReviewerStanding {
  const { actor } = reader;
  const withdraws = request.requesterUserId === actor.userId;
  const running = request.expiresAt > reader.now;
  const pending = running && request.status === "pending";
  if (!pending && !(running && request.status === "changes_requested")) return { mayDecide: false, mayEdit: false, mayReject: false, barred: null };
  const barred = barFor(request, reader.part, reader.selfReview);
  const assignedToOther = request.assignedMembershipId !== null && request.assignedMembershipId !== actor.membershipId;
  const mayDecide = reader.mayOperate && pending && !barred && (!assignedToOther || actor.role === "admin");
  return { barred, ...(barred === "starter" && reader.likely ? { likely: true as const } : {}), mayDecide, mayEdit: mayDecide && reader.editable, mayReject: reader.mayOperate && (withdraws || pending) };
}
