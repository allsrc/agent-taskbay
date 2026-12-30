import type { DecisionStatus } from "./decision-types";

/**
 * Why this person may not send to a conversation now: an approval is open, or the agent asked for one and did not get it.
 * Also the `error.details` of a 409 with the same `error.kind`. `hidden` counts requests they may not read.
 */
export interface ApprovalBlock {
  kind: "approval_open" | "approval_unanswered";
  requests: Array<{ id: string; taskId: string; title: string; status: DecisionStatus; expiresAt: string }>;
  hidden: number;
}
