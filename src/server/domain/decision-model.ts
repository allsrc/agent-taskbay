import type { CommandStatus, JsonValue } from "./persistence-model";

/** Approval-grade outcomes. `delegate` reassigns without deciding; `request_changes` returns to the proposer. */
export type DecisionOutcome = "approve" | "reject" | "edit" | "request_changes" | "delegate";
export type DecisionRequestStatus = "pending" | "approved" | "rejected" | "changes_requested" | "expired" | "superseded";
/** `unstated`: the agent's format has no word for risk. Only a reader of such a format may store it; people and our own extension always state one. */
export type DecisionRisk = "low" | "medium" | "high" | "unstated";
export type ExecutionStatus = "pending" | "dispatching" | "succeeded" | "failed" | "uncertain";
/** What the delivery of an approved text amounts to. A command the agent refused, or that Taskbay held back, did not execute: a definite failure. */
export const executionStatus = (command: CommandStatus): ExecutionStatus => command === "rejected" ? "failed" : command;
/** Why the decision service said no. For a card and the audit trail; the message stays for people. */
export type DecisionRefusal = "not_found" | "not_allowed" | "closed" | "expired" | "awaiting_revision" | "outcome_not_allowed" | "barred" | "assigned_elsewhere" | "outdated" | "console_only" | "invalid";
/** Where a decision made in a chat came from: the saved press, the channel, and the outside account that pressed. */
export interface ClickEvidence { clickId: string; channelId: string; externalId: string }
/** The start of every idempotency key that belongs to a press. Callers of the API cannot use it. */
export const CLICK_KEY = "click:";

/** Values a structured reply may carry: exactly what the ADR 0020 form field kinds produce. */
export type StructuredValues = Record<string, string | number | boolean>;

/**
 * Typed actions: each sends one reply into the task the request is scoped to. Scope (agent, tenant, skill, task) is
 * fixed on the request, never taken from the action content.
 * - `send_message`: a text reply (optionally with extra data in the message metadata).
 * - `send_data` (ADR 0015 addendum): validated values for a pinned form definition, sent as one JSON data part. The form
 *   is part of the digest, so a reviewer's edit can change values but never the form that gives them meaning.
 */
export type ProposedAction =
  | { kind: "send_message"; text: string; data?: Record<string, JsonValue> }
  | { kind: "send_data"; form: Record<string, JsonValue>; values: StructuredValues };
export type ProposedActionKind = ProposedAction["kind"];

/** Reviewer policy snapshot recorded with each request and with each decision made under it. */
export interface DecisionPolicy {
  allowedOutcomes: DecisionOutcome[];
  /** When true, the user who requested the decision cannot decide it, also where people may review their own work. */
  separationOfDuties: boolean;
  /** Only on a decision: whether the reviewer had a part in the work. Missing on decisions made before this was recorded. */
  selfReview?: boolean;
  /** Only on an edit: the mark of the question that the reviewer saw when they changed the text. Missing when the decision did not say. */
  question?: string;
}

export interface DecisionRequestRecord {
  id: string;
  organizationId: string;
  taskId: string;
  agentId: string;
  tenant: string;
  skillId: string | null;
  kind: ProposedActionKind;
  status: DecisionRequestStatus;
  requestKey: string;
  title: string;
  summary: string;
  risk: DecisionRisk;
  policy: DecisionPolicy;
  requesterUserId: string | null;
  assignedMembershipId: string | null;
  currentRevision: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/** Somebody can still settle it: decide it, or write the new version that a reviewer asked for. */
export const openRequest = ({ status, expiresAt }: Pick<DecisionRequestRecord, "status" | "expiresAt">, now: Date): boolean => (status === "pending" || status === "changes_requested") && expiresAt > now;

/** Immutable. A revision's digest is the identity that approval and execution both reference. */
export interface DecisionRevisionRecord {
  id: string;
  organizationId: string;
  requestId: string;
  number: number;
  action: ProposedAction;
  digest: string;
  authorType: "agent" | "user" | "system";
  authorUserId: string | null;
  createdAt: Date;
}

/** Immutable. The row alone identifies who decided which exact revision, when, and why. */
export interface DecisionRecord {
  id: string;
  organizationId: string;
  requestId: string;
  revisionId: string;
  revisionDigest: string;
  outcome: DecisionOutcome;
  rationale: string;
  reviewerUserId: string;
  reviewerMembershipId: string;
  delegateMembershipId: string | null;
  idempotencyKey: string;
  inputDigest: string;
  policy: DecisionPolicy;
  createdAt: Date;
}

/** Correlates the approved revision with the dispatched command and the observed task outcome. */
export interface DecisionExecutionRecord {
  id: string;
  organizationId: string;
  decisionId: string;
  revisionId: string;
  revisionDigest: string;
  commandId: string;
  messageId: string;
  status: ExecutionStatus;
  observedTaskState: string | null;
  observedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}
