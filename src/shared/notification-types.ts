/** Browser-facing shapes returned by /api/notifications. Content-light by design: titles the console already shows. */
export type NotificationKind =
  | "approval.requested" | "approval.revised" | "approval.assigned" | "approval.decided" | "approval.expiring" | "approval.expired" | "approval.superseded" | "approval.not_sent"
  | "approval.unanswered" | "approval.not_received" | "approval.recorded"
  | "task.assigned" | "task.escalated" | "task.needs_input" | "task.finished" | "task.failed"
  | "channel.linked" | "channel.unreachable" | "channel.broken" | "test";
export interface NotificationView {
  id: string; kind: NotificationKind; title: string; body: string;
  /** Console-relative path. */
  link: string; taskId: string | null; createdAt: string; readAt: string | null;
  /** What it asked for is done: the request is closed, or the task no longer waits. One about an assigned or escalated task is done when the task is finished or no longer the reader's. */
  resolved: boolean;
}
export interface InboxPage { items: NotificationView[]; next: string | null; unread: number }
export interface ChannelStatus {
  configured: boolean; enabledForOrganization: boolean; host: string | null;
  counts: { pending: number; processing: number; delivered: number; failed: number };
  lastFailure: { at: string; message: string | null } | null;
}
