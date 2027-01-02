/** Browser-facing shapes returned by /api/decisions. Mirrors the server views; carries no secrets. */
export type DecisionStatus = "pending" | "approved" | "rejected" | "changes_requested" | "expired" | "superseded";
export type DecisionOutcome = "approve" | "reject" | "edit" | "request_changes" | "delegate";
/** `unstated`: the agent's format has no word for risk. It is shown as "Risk not stated" and never filled in. */
export type DecisionRisk = "low" | "medium" | "high" | "unstated";
export type ExecutionStatus = "pending" | "dispatching" | "succeeded" | "failed" | "uncertain";

/** Typed actions; a new kind adds a variant here, a server variant and a renderer in the approvals component registry. */
export type ProposedAction =
  | { kind: "send_message"; text: string; data?: Record<string, unknown> }
  | { kind: "send_data"; form: Record<string, unknown>; values: Record<string, string | number | boolean> };

/** The part a person had in the work under review, which keeps them from deciding it. Same names as the server's rule. */
export type BarReason = "requester" | "author" | "starter" | "sender";
/** Computed by the server; the browser never works it out. */
export interface ReviewerStanding {
  mayDecide: boolean;
  /** Whether they may also change the text while they approve it. Not while other work that they caused waits for an approval in the same conversation, or an answer to them was lost there. */
  mayEdit: boolean;
  mayReject: boolean; barred: BarReason | null;
  /** With `barred: "starter"`: nobody knows for certain that this person started the work. */
  likely?: boolean;
  /** Nobody may approve this request. Everyone who may operate the agent had a part in the work, or the request is assigned to someone who had. Left out while somebody can. */
  nobodyLeft?: boolean;
  /** With `nobodyLeft`: only the assignment stands in the way. The name of the person it is assigned to, who may not decide it any more. */
  assignedTo?: string;
}

export interface DecisionRequestView {
  id: string; taskId: string; agentId: string; tenant: string; skillId: string | null; kind: ProposedAction["kind"];
  status: DecisionStatus; title: string; summary: string; risk: DecisionRisk;
  policy: { allowedOutcomes: DecisionOutcome[]; separationOfDuties: boolean };
  requesterUserId?: string | null; assignedMembershipId: string | null; currentRevision: number; expiresAt: string; createdAt: string; updatedAt: string;
  agentName?: string; taskTitle?: string | null; taskState?: string | null; taskRemoteId?: string | null;
  /** What the signed-in person may do with this request. Only in a list for one task or conversation. */
  viewer?: ReviewerStanding;
}
export interface DecisionRevisionView { id: string; number: number; action: ProposedAction; digest: string; authorType: string; authorUserId: string | null; createdAt: string }
export interface DecisionView {
  id: string; requestId: string; revisionId: string; revisionDigest: string; outcome: DecisionOutcome; rationale: string;
  reviewerUserId: string; reviewerMembershipId: string; delegateMembershipId: string | null; createdAt: string;
  /** The reviewer had a part in the work. Recorded for every outcome, so also when such a person rejected, which they always may. */
  selfReview: boolean;
  /** Decided in a chat, with this outside account. Left out for decisions made in Taskbay. */
  via?: { surface: "slack" | "teams"; account: string };
}
export interface DecisionExecutionView {
  id: string; decisionId: string; revisionId: string; revisionDigest: string; commandId: string; messageId: string;
  status: ExecutionStatus; observedTaskState: string | null; observedAt: string | null; error: string | null; updatedAt: string;
}
/** What the agent waits for now. */
export interface AgentQuestion {
  /** Stays the same as long as the agent waits for the answer to the same question. An edit sends it back, so that it never answers another one. */
  mark: string;
  /** It waits for an answer. The rest is about that answer. */
  waiting: boolean;
  /** The question in words. `null` when it has none. */
  text: string | null;
  /** The title of the form that it asks to fill in. */
  form?: string;
  /** It has more than its text and that form: data, a file or a link. Only the task shows that, and the mark counts for it too. */
  more?: boolean;
  /** The current version was not written for this question, so it is not sent when it is approved as it is. */
  other: boolean;
  /** The proposal fills in a form that this question does not ask for, so that no change of its values makes it an answer. */
  otherForm?: boolean;
}
export interface DecisionDetail { request: DecisionRequestView; revisions: DecisionRevisionView[]; decisions: DecisionView[]; executions: DecisionExecutionView[];
  /** Display names keyed by user ID and membership ID, for people in this organization only. */
  people: Record<string, string>;
  /** The signed-in reviewer, so the page can explain why a decision is unavailable. */
  viewer: { userId: string; membershipId: string; role: string } & ReviewerStanding;
  /** Who started the task. `likely`: they may have, but nobody knows for certain. `outside`: it was started outside Taskbay, by someone Taskbay does not know. */
  origin: { startedByUserId: string | null; likely?: boolean; outside: boolean };
  /** Only for a proposal of a person that is open: what its text would answer. */
  question?: AgentQuestion }
export interface ReviewerOption { membershipId: string; displayName: string; role: string; self: boolean; barred: BarReason | null }
