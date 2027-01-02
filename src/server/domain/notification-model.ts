import { terminalTask, waitingTask } from "./task-state";

/** Actionable events people are told about. Each is raised in the transaction that causes it. */
export type NotificationKind =
  | "approval.requested" | "approval.revised" | "approval.assigned" | "approval.decided"
  | "approval.expiring" | "approval.expired" | "approval.superseded" | "approval.not_sent"
  | "approval.unanswered" | "approval.not_received" | "approval.recorded"
  | "task.assigned" | "task.escalated" | "task.needs_input" | "task.finished" | "task.failed"
  | "channel.linked" | "channel.unreachable" | "channel.broken"
  | "test";

/** The outbox payload. Recipients and wording are decided later by the fan-out worker, from current state. */
export interface NotificationEvent {
  kind: NotificationKind;
  /** Local task the event concerns; visibility of the notification follows this task. */
  taskId?: string;
  /** Approval request ID for approval events, channel ID for channel events. */
  subjectId?: string;
  actorUserId?: string | null;
  fromMembershipId?: string | null;
  toMembershipId?: string | null;
  /**
   * approve | reject | edit | request_changes for decisions; auth | input for needs_input; for not_sent, why it was held back; the version for unanswered;
   * our code for channel events; a link ID for a test of one link.
   * `approval.recorded` has the chat and the outcome, `slack:approve` or `teams:reject`, and the person in `toMembershipId`. Its `actorUserId` stays empty: whoever acted is never told, and here that is the reader.
   */
  detail?: string;
}

export interface NotificationRecord {
  /** Equals the outbox message ID of its event, so reprocessing can never duplicate it. */
  id: string;
  organizationId: string;
  kind: NotificationKind;
  taskId: string | null;
  subjectId: string | null;
  actorUserId: string | null;
  title: string;
  body: string;
  /** Console-relative path, never an absolute URL. */
  link: string;
  createdAt: Date;
}

export interface NotificationRecipientRecord {
  id: string;
  notificationId: string;
  organizationId: string;
  membershipId: string;
  /** Durable per-person read state. */
  readAt: Date | null;
  createdAt: Date;
}

/** One inbox row: a notification as seen by one recipient. */
export interface InboxItem extends NotificationRecord { recipientId: string; readAt: Date | null }

const ASKS: ReadonlySet<NotificationKind> = new Set(["approval.requested", "approval.revised", "approval.assigned", "approval.unanswered", "approval.expiring", "approval.not_sent", "approval.not_received",
  "task.assigned", "task.escalated", "task.needs_input"]);
/** Whether a kind asks its reader to do something. The others only tell them something, so there is nothing that could be done already. */
export const asksToAct = (kind: NotificationKind): boolean => ASKS.has(kind);

/** An approved text did not reach the agent. The request is closed, so what is left to do shows only in the task. */
const NOT_THERE: ReadonlySet<NotificationKind> = new Set(["approval.not_sent", "approval.not_received"]);

/**
 * Whether what a notification asked its reader for is done: the approval request is closed, or the agent no longer waits for a person, also
 * after an approved text that did not reach it. A task
 * that was assigned or escalated asks its owner for more than one answer, so that is done when the task is finished or no longer the reader's.
 * A test asks for nothing, and neither does a channel, which has no task.
 */
export function notificationResolved(kind: NotificationKind, now: { requestOpen: boolean; taskState: string | null; owned: boolean }): boolean {
  if (kind.startsWith("approval.") && !NOT_THERE.has(kind)) return !now.requestOpen;
  if (kind === "test" || now.taskState === null) return false;
  if (kind === "task.needs_input" || NOT_THERE.has(kind)) return !waitingTask(now.taskState);
  return terminalTask(now.taskState) || ((kind === "task.assigned" || kind === "task.escalated") && !now.owned);
}
