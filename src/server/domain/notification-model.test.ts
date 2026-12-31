import { describe, expect, it } from "vitest";
import { notificationResolved, type NotificationKind } from "./notification-model";

describe("whether what a notification asked for is done", () => {
  const resolved = (kind: NotificationKind, taskState: string | null, requestOpen = false, owned = true) => notificationResolved(kind, { taskState, requestOpen, owned });
  it("follows the request for an approval, whatever the task does", () => {
    for (const kind of ["approval.requested", "approval.revised", "approval.assigned", "approval.expiring"] as const) {
      expect(resolved(kind, "TASK_STATE_INPUT_REQUIRED", true)).toBe(false);
      expect(resolved(kind, "TASK_STATE_INPUT_REQUIRED", false)).toBe(true);
    }
  });
  it("is done for a question once the agent no longer waits", () => {
    for (const state of ["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED", "INPUT_REQUIRED"]) expect(resolved("task.needs_input", state)).toBe(false);
    for (const state of ["TASK_STATE_WORKING", "TASK_STATE_COMPLETED"]) expect(resolved("task.needs_input", state)).toBe(true);
  });
  it("stays open for an approved text that did not reach the agent until the agent no longer waits, though its request is closed", () => {
    for (const kind of ["approval.not_sent", "approval.not_received"] as const)
      expect([resolved(kind, "TASK_STATE_INPUT_REQUIRED"), resolved(kind, "TASK_STATE_WORKING")], kind).toEqual([false, true]);
  });
  it("is done for owned work only when the task is finished, or is no longer the reader's", () => {
    for (const kind of ["task.assigned", "task.escalated"] as const) {
      expect(resolved(kind, "TASK_STATE_WORKING")).toBe(false);
      expect(resolved(kind, "TASK_STATE_CANCELED")).toBe(true);
      expect(resolved(kind, "TASK_STATE_WORKING", false, false)).toBe(true);
    }
  });
  it("is never done for a test or a channel, which ask for nothing", () => { for (const kind of ["test", "channel.linked", "channel.broken"] as const) expect(resolved(kind, null)).toBe(false); });
});
