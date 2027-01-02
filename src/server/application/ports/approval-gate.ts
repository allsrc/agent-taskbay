import type { DecisionRequestStatus } from "../../domain/decision-model";
import type { Contributor } from "../../domain/review-rule";

/** What a message can reach, in the agent's own IDs and read from the message itself, so accepting and sending always judge the same thing. */
export interface SendTarget { taskId: string | null; contextId: string | null; referenceTaskIds: readonly string[] }
export interface WaitingApproval { id: string; taskId: string; title: string; status: DecisionRequestStatus; agentId: string; skillId: string | null; expiresAt: Date;
  /** The agent asked for it, not a person. */
  fromAgent: boolean }
/** The approval that a command brings to the agent. `editorUserId`: the reviewer, if they changed the text while they approved it. */
export interface Delivery { requestId: string; reviewerMembershipId: string; editorUserId: string | null }
/** The question that an approved text was written for: what the agent asked in this task at this moment, or the one with the mark `shown`, which the reviewer read when they changed the text. */
export interface ApprovedQuestion { taskId: string; askedAt: Date; shown?: string }
/** What stands in the way of an answer to a task: an open request in its conversation, and the tasks there whose agent asked for an approval that is open or was not given. */
export interface HeldTask { open: boolean; asked: string[] }
/** The agent's answer to a message was lost. `readAgain`: the message named a task, which is read again, so more will be known soon. */
export interface LostAnswer { readAgain: boolean }
export interface ApprovalGate {
  /** Open requests in reach; with `since`, also requests that changed after it. */
  blocking(organizationId: string, agentId: string, target: SendTarget, now: Date, since?: Date): Promise<WaitingApproval[]>;
  /** Tasks in reach whose agent asked for an approval and has not been sent anything since: the newest such request of each. */
  unanswered(organizationId: string, agentId: string, target: SendTarget): Promise<WaitingApproval[]>;
  /** The same two questions for an answer to each of many tasks, in one query. `asked` includes the task itself. Tasks with nothing in the way are left out. */
  holding(organizationId: string, taskIds: readonly string[], now: Date): Promise<Map<string, HeldTask>>;
  /** Who caused the work on each task. One query for the whole list. */
  contributors(organizationId: string, taskIds: readonly string[]): Promise<Map<string, Contributor[]>>;
  /** The agent's answer to a message of this person that was lost in reach, if nothing was learned since. What it asked is then unknown. Of several, one that nothing is read again for decides. */
  unconfirmed(organizationId: string, agentId: string, target: SendTarget, userId: string): Promise<LostAnswer | undefined>;
  /** The same for an answer to each of many tasks: the ones where it is so. */
  unconfirmedTasks(organizationId: string, taskIds: readonly string[], userId: string): Promise<ReadonlyMap<string, LostAnswer>>;
  /** Who sent a command, also one that the previous release accepted. */
  sender(commandId: string): Promise<string | null>;
  /** Whether a command delivers an approval. Never read this from its key or metadata: callers choose both. */
  delivery(commandId: string): Promise<Delivery | undefined>;
  /**
   * The question that the approved text of a command was written for. A request of the agent is its question from when it opened. A text of a person is
   * about the question that stood there when they wrote the approved version. If the reviewer edited it, it is about the question that they saw, or, if the
   * decision does not say which, about the one of the version that they changed.
   */
  approvedQuestion(commandId: string): Promise<ApprovedQuestion | undefined>;
}
