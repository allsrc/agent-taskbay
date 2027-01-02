import type { DecisionRequestRecord } from "../../domain/decision-model";
import type { JsonValue } from "../../domain/persistence-model";
import { barReason, involvement, type BarReason, type Contributor } from "../../domain/review-rule";
import { NOTHING_TO_READ, type ApprovalBlock } from "../../../shared/approval-block";
import { startOver } from "../../../shared/bar-text";
import type { ReviewerStanding } from "../../../shared/decision-types";
import type { InboxBlock } from "../../../shared/inbox-types";
import type { Access, PersonAccess } from "../ports/access";
import type { ApprovalGate, HeldTask, LostAnswer, SendTarget, WaitingApproval } from "../ports/approval-gate";
import type { PersonActor } from "../ports/actor";
import type { HeldKind } from "../ports/command-dispatch";
import type { DecisionPorts, DecisionRepository } from "../ports/decisions";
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
  approval_unanswered: "The agent asked for an approval, and Taskbay does not know that it got one. You had a part in this work, so someone else must answer.",
  approval_unknown: "Taskbay did not get the agent's answer to your last message here, so it cannot tell whether the agent asked for an approval.",
};
const whatHelps = (readAgain?: boolean) => (readAgain ? "Look again in a minute, ask someone else to look, or start a new conversation." : NOTHING_TO_READ);
const NOBODY_LEFT = `The agent asked for an approval, and Taskbay does not know that it got one. You had a part in this work, and nobody is left who may answer. ${startOver("Cancel the task")}`;
export const blockText = ({ kind, readAgain, requests }: Pick<ApprovalBlock, "kind" | "readAgain" | "requests">) => kind === "approval_unknown" ? `${BLOCK_TEXT[kind]} ${whatHelps(readAgain)}`
  : requests.some((request) => request.nobodyLeft) ? NOBODY_LEFT : BLOCK_TEXT[kind];
/** The same for a message that waited behind the one whose answer was lost. */
export const heldBehindLost = ({ readAgain }: LostAnswer) =>
  `Not sent: Taskbay did not get the agent's answer to your message before this one, so it cannot tell whether the agent asked for an approval. ${whatHelps(readAgain)}`;

type Operator = Awaited<ReturnType<DecisionPorts["operators"]>>[number];
/** Of these requests, those that nobody can settle: `may` is true of none of the people who may operate the agent. They are read once for each agent and skill. */
export async function withNobodyLeft<Request extends { id: string; agentId: string; skillId: string | null }>({ operators }: Pick<DecisionPorts, "operators">, organizationId: string,
  requests: readonly Request[], may: (request: Request, operator: Operator) => boolean): Promise<ReadonlyMap<string, readonly Operator[]>> {
  const read = new Map<string, Operator[]>(), stuck = new Map<string, readonly Operator[]>();
  for (const request of requests) {
    const scope = `${request.agentId}:${request.skillId}`;
    const people = read.get(scope) ?? await operators(organizationId, request);
    read.set(scope, people);
    if (!people.some((operator) => may(request, operator))) stuck.set(request.id, people);
  }
  return stuck;
}

/**
 * Why this person may not send to the target now, or null. While an approval is open nobody may. When the agent asked for one and
 * did not get it, the people who caused the work may not answer in its place, unless the installation lets people review their own work.
 * When its answer to this person was lost, it may have asked too: they wait until Taskbay knows.
 */
export async function sendBlock({ gate, access, operators }: { gate: ApprovalGate; access: PersonAccess } & Pick<DecisionPorts, "operators">, selfReview: boolean, agentId: string, target: SendTarget, now: Date): Promise<ApprovalBlock | null> {
  const { organizationId, userId } = access.actor;
  const block = (kind: ApprovalBlock["kind"], found: WaitingApproval[], stuck?: ReadonlyMap<string, unknown>): ApprovalBlock => {
    // Someone may send here without being allowed to read every task in the conversation. Then they learn only that there is a request.
    const readable = found.filter((request) => access.allows(request.agentId, "read", request.skillId));
    return { kind, hidden: found.length - readable.length, requests: readable.map(({ id, taskId, title, status, expiresAt }) =>
      ({ id, taskId, title, status, expiresAt: expiresAt.toISOString(), ...(stuck?.has(id) ? { nobodyLeft: true } : {}) })) };
  };
  const open = await gate.blocking(organizationId, agentId, target, now);
  if (open.length) return block("approval_open", open);
  if (selfReview) return null;
  const unanswered = await gate.unanswered(organizationId, agentId, target);
  const contributors = unanswered.length ? await gate.contributors(organizationId, unanswered.map((request) => request.taskId)) : new Map<string, Contributor[]>();
  const contributes = (taskId: string, who: string) => contributors.get(taskId)?.some((contributor) => contributor.userId === who) ?? false;
  const own = unanswered.filter((request) => contributes(request.taskId, userId));
  if (own.length) return block("approval_unanswered", own, await withNobodyLeft({ operators }, organizationId, own, (request, operator) => !contributes(request.taskId, operator.userId)));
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
  /** Whether it is only likely that this person started the work on the task. */
  likely(taskId: string, userId: string): boolean;
  contributors(taskId: string): readonly Contributor[];
}

/** Who had which part in the work under review, for one request or a page of them, and in the work on other tasks: two queries either way. */
export async function loadInvolvement(ports: { gate: Pick<ApprovalGate, "contributors">; requests: Pick<DecisionRepository, "currentAuthors"> },
  organizationId: string, requests: readonly DecisionRequestRecord[], otherTaskIds: readonly string[] = []): Promise<Involvement> {
  const authors = await ports.requests.currentAuthors(organizationId, requests.map((request) => request.id));
  const contributors = await ports.gate.contributors(organizationId, [...new Set([...requests.map((request) => request.taskId), ...otherTaskIds])]);
  const of = (taskId: string) => contributors.get(taskId) ?? [];
  return { contributors: of, likely: (taskId, userId) => of(taskId).some((contributor) => contributor.userId === userId && contributor.likely), part: (request, userId) => involvement(userId, { requesterUserId: request.requesterUserId, authorUserId: authors.get(request.id) ?? null }, of(request.taskId)) };
}

/** Why someone else must decide this request, under the rule of this installation. */
export const barFor = (request: DecisionRequestRecord, part: BarReason | null, selfReview: boolean) =>
  barReason(part, { selfReview, separationOfDuties: request.policy.separationOfDuties });

type EditBlock = Extract<HeldKind, "approval_open" | "approval_unknown">;
/**
 * Of the tasks under review, those whose approved text this person may not change, and why. The text reaches the whole conversation, where it
 * can pass for the answer to another task. So nobody writes it who caused work there that waits for an approval, or whose last message there
 * got no answer: a chat message of theirs is held too. What they had to do with the task itself is for `barFor`.
 */
export async function loadEditBlocks(gate: Pick<ApprovalGate, "holding" | "unconfirmedTasks" | "contributors">, organizationId: string, taskIds: readonly string[], userId: string, now: Date): Promise<ReadonlyMap<string, EditBlock>> {
  const held = await gate.holding(organizationId, taskIds, now);
  const lost = await gate.unconfirmedTasks(organizationId, taskIds, userId);
  const others = (taskId: string) => held.get(taskId)?.asked.filter((id) => id !== taskId) ?? [];
  const contributors = await gate.contributors(organizationId, [...new Set(taskIds.flatMap(others))]);
  const caused = (taskId: string) => others(taskId).some((id) => contributors.get(id)?.some((contributor) => contributor.userId === userId));
  return new Map(taskIds.flatMap((taskId): Array<[string, EditBlock]> => (caused(taskId) ? [[taskId, "approval_open"]] : lost.has(taskId) ? [[taskId, "approval_unknown"]] : [])));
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

/** Whether someone may approve this request, or else the new version that a reviewer asked for. Whoever writes that one is its author then, not whoever wrote this one. */
export function mayApprove(request: DecisionRequestRecord, involved: Involvement, selfReview: boolean, { userId, membershipId, role }: Operator): boolean {
  const part = request.status === "changes_requested" ? involvement(userId, { requesterUserId: request.requesterUserId, authorUserId: null }, involved.contributors(request.taskId)) : involved.part(request, userId);
  return !barFor(request, part, selfReview) && (request.assignedMembershipId === null || request.assignedMembershipId === membershipId || role === "admin");
}

/** What a standing says about each of these open requests that nobody may approve: also whom it is assigned to, if only that stands in the way. */
export async function loadStuck(ports: Pick<DecisionPorts, "operators" | "nameOf">, organizationId: string, requests: readonly DecisionRequestRecord[], involved: Involvement, selfReview: boolean): Promise<ReadonlyMap<string, Pick<ReviewerStanding, "nobodyLeft" | "assignedTo">>> {
  const stuck = await withNobodyLeft(ports, organizationId, requests, (request, operator) => mayApprove(request, involved, selfReview, operator));
  const found = new Map<string, Pick<ReviewerStanding, "nobodyLeft" | "assignedTo">>();
  for (const request of requests.filter(({ id }) => stuck.has(id))) {
    const another = request.assignedMembershipId !== null && stuck.get(request.id)!.some((operator) => mayApprove({ ...request, assignedMembershipId: null }, involved, selfReview, operator));
    found.set(request.id, { nobodyLeft: true, ...(another ? { assignedTo: await ports.nameOf(organizationId, request.assignedMembershipId!) ?? "someone" } : {}) });
  }
  return found;
}

/** What a person may do with a request now. `decide` enforces the same rules. */
export function reviewerStanding(request: DecisionRequestRecord, reader: { actor: PersonActor; mayOperate: boolean; part: BarReason | null; likely: boolean; editable: boolean; selfReview: boolean; now: Date }): ReviewerStanding {
  const { actor } = reader;
  const withdraws = request.requesterUserId === actor.userId;
  const running = request.expiresAt > reader.now;
  const pending = running && request.status === "pending";
  if (!pending && !(running && request.status === "changes_requested")) return { mayDecide: false, mayEdit: false, mayReject: false, barred: null };
  const barred = barFor(request, reader.part, reader.selfReview);
  const assignedToOther = request.assignedMembershipId !== null && request.assignedMembershipId !== actor.membershipId;
  const mayDecide = reader.mayOperate && pending && !barred && (!assignedToOther || actor.role === "admin");
  return { barred, ...(barred === "starter" && reader.likely ? { likely: true } : {}), mayDecide, mayEdit: mayDecide && reader.editable, mayReject: reader.mayOperate && (withdraws || pending) };
}
