import type { DecisionRequestStatus } from "../../domain/decision-model";
import type { Contributor } from "../../domain/review-rule";

/** What a message can reach, in the agent's own IDs and read from the message itself, so accepting and sending always judge the same thing. */
export interface SendTarget { taskId: string | null; contextId: string | null; referenceTaskIds: readonly string[] }
export interface WaitingApproval { id: string; taskId: string; title: string; status: DecisionRequestStatus; agentId: string; skillId: string | null; expiresAt: Date }
/** What stands in the way of an answer to a task: an open request in its conversation, and the tasks there whose agent got no approval. */
export interface HeldTask { open: boolean; unanswered: string[] }
export interface ApprovalGate {
  /** Open requests in reach; with `since`, also requests that changed after it. */
  blocking(organizationId: string, agentId: string, target: SendTarget, now: Date, since?: Date): Promise<WaitingApproval[]>;
  /** Tasks in reach whose agent asked for an approval and has not been sent anything since: the newest such request of each. */
  unanswered(organizationId: string, agentId: string, target: SendTarget): Promise<WaitingApproval[]>;
  /** The same two questions for an answer to each of many tasks, in one query. Tasks with nothing in the way are left out. */
  holding(organizationId: string, taskIds: readonly string[], now: Date): Promise<Map<string, HeldTask>>;
  /** Who caused the work on each task (D11). One query for the whole list. */
  contributors(organizationId: string, taskIds: readonly string[]): Promise<Map<string, Contributor[]>>;
  /** Whether a command delivers an approval. Never read this from its key or metadata: callers choose both. */
  isDelivery(commandId: string): Promise<boolean>;
}
