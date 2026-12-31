import { describe, expect, it } from "vitest";
import { askOf, safeLink, unreadLabel } from "./notification-view";

describe("notification view helpers", () => {
  it("caps the unread badge", () => {
    expect([unreadLabel(0), unreadLabel(7), unreadLabel(99), unreadLabel(100), unreadLabel(250)]).toEqual(["0", "7", "99", "99+", "99+"]);
  });
  it("separates items that ask for action from those that inform", () => {
    for (const kind of ["approval.requested", "approval.assigned", "approval.unanswered", "approval.not_received", "task.needs_input", "task.escalated"] as const) {
      expect(askOf({ kind, resolved: false }), kind).toBe("action");
      expect(askOf({ kind, resolved: true }), kind).toBe("done");
    }
    for (const kind of ["approval.decided", "approval.recorded", "task.finished", "channel.linked", "channel.broken"] as const) expect(askOf({ kind, resolved: false }), kind).toBeNull();
  });
  it("only navigates to known console paths", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(safeLink(`/approvals/${id}`)).toBe(`/approvals/${id}`);
    expect(safeLink(`/tasks/${id}`)).toBe(`/tasks/${id}`);
    for (const link of ["/notifications", "/settings", "/admin/channels", "/admin/channels/slack"]) expect(safeLink(link)).toBe(link);
    for (const hostile of ["https://evil.example/x", "//evil.example", "javascript:alert(1)", "/api/audit", "/approvals/../settings", "/tasks/not-an-id", "/settings/x", "/admin/channels/other", "/admin/people"]) expect(safeLink(hostile)).toBe("/tasks");
  });
});
