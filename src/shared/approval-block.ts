import type { DecisionStatus } from "./decision-types";

/** How the message ID of an approved text starts. No other message may have such an ID. */
export const DELIVERY_ID_PREFIX = "decision-";

/**
 * Why this person may not send to a conversation now: an approval is open, the agent asked for one and did not get it, or its answer to
 * their last message was lost, so that nobody knows what it asked.
 * Also the `error.details` of a 409 with the same `error.kind`. `hidden` counts requests they may not read.
 */
export interface ApprovalBlock {
  kind: "approval_open" | "approval_unanswered" | "approval_unknown";
  requests: Array<{ id: string; taskId: string; title: string; status: DecisionStatus; expiresAt: string;
    /** Only with `approval_unanswered`, as in `ReviewerStanding`: nobody may answer the agent in this task or approve a reply to it. */
    nobodyLeft?: boolean }>;
  hidden: number;
  /**
   * Only with `approval_unknown`: whether Taskbay reads the task that the lost message named again, so that trying again in a minute can help.
   * If not, as when the message named no task, do not count on the conversation opening by itself. `NOTHING_TO_READ` says what helps then.
   */
  readAgain?: boolean;
}

export const NOTHING_TO_READ = "Start a new conversation, or ask someone else who can work with the agent to write here.";
