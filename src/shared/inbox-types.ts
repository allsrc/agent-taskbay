import type { BarReason, DecisionRisk } from "./decision-types";

/** Browser-facing shapes returned by /api/inbox. One row per task or approval request the caller may read. */
export type InboxKind = "task" | "approval";
export type InboxView = "all" | "active" | "needs-input" | "assigned" | "overdue" | "done";

/**
 * Why the signed-in person can't settle something that waits for a person: they may only read it, had a part in the work (`barred` says which),
 * it is assigned to someone else, or the server would refuse their answer, with the same words as `ApprovalBlock`.
 */
export type InboxBlock = "read_only" | "barred" | "assigned" | "approval_open" | "approval_unanswered" | "approval_unknown";

export interface InboxItem {
  kind: InboxKind;
  /** Local task ID or decision request ID; the detail route is derived from `kind` and `id`. */
  id: string;
  /** For approvals, the task the request is about. */
  taskId: string;
  agentId: string;
  agentName: string;
  skillId: string | null;
  /** Task state (`TASK_STATE_*`) or approval status (`pending`, `changes_requested`, …). */
  status: string;
  /** True while the item still waits on someone: a non-terminal task or an unresolved approval. */
  open: boolean;
  /** It waits for a person, and the signed-in one may settle it: decide it, write the new version that was asked for, or answer the agent. */
  needsYou: boolean;
  /** It waits for a person who can't be the signed-in one. */
  blocked?: InboxBlock;
  /** With `approval_unknown`, as in `ApprovalBlock`. */
  readAgain?: boolean;
  title: string;
  risk: DecisionRisk | null;
  /** For approvals: why the signed-in person may not decide it. */
  barred?: BarReason | null;
  assigneeMembershipId: string | null;
  assigneeName: string | null;
  /** Task due time. Approvals carry `expiresAt` instead. */
  dueAt: string | null;
  expiresAt: string | null;
  escalationLevel: number;
  updatedAt: string;
}
export interface InboxPageView { items: InboxItem[]; next: string | null }
