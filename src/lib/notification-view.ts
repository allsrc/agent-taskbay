import type { NotificationKind, NotificationView } from "@/shared/notification-types";

/** Fired on `window` after a read mark so other parts of the page (the navigation badge) refresh immediately. */
export const NOTIFICATIONS_CHANGED = "a2a-notifications-changed";

/** The badge shows at most "99+", since the server counts at most the latest hundred unread. */
export const unreadLabel = (unread: number) => unread > 99 ? "99+" : String(unread);

const URGENT_KINDS: NotificationKind[] = ["approval.requested", "approval.revised", "approval.assigned", "approval.expiring", "approval.not_sent", "approval.unanswered", "approval.not_received", "task.needs_input", "task.escalated"];
/** What a notification still asks of the reader: to act, nothing because that is done, or nothing at all because it only told them something. */
export const askOf = ({ kind, resolved }: Pick<NotificationView, "kind" | "resolved">): "action" | "done" | null => (!URGENT_KINDS.includes(kind) ? null : resolved ? "done" : "action");

export const KIND_LABEL: Record<NotificationKind, string> = {
  "approval.requested": "Approval", "approval.revised": "Approval", "approval.assigned": "Approval", "approval.decided": "Approval",
  "approval.expiring": "Approval", "approval.expired": "Approval", "approval.superseded": "Approval", "approval.not_sent": "Approval",
  "approval.unanswered": "Approval", "approval.not_received": "Approval", "approval.recorded": "Approval", "channel.linked": "Channel", "channel.unreachable": "Channel", "channel.broken": "Channel",
  "task.assigned": "Task", "task.escalated": "Task", "task.needs_input": "Task", "task.finished": "Task", "task.failed": "Task", test: "Test",
};

/** Only same-origin console paths are ever navigated to; anything else falls back to the Tasks list. */
export const safeLink = (link: string) => /^\/(?:(?:approvals|tasks|notifications)(?:\/[0-9a-f-]{36})?|settings|admin\/channels(?:\/(?:slack|teams|email|webhook))?)$/.test(link) ? link : "/tasks";
