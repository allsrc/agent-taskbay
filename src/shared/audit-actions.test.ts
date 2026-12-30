import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, currentAuditAction } from "./audit-actions";

describe("audit actions", () => {
  it("lists each action once, within the length of its column", () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    for (const action of AUDIT_ACTIONS) { expect(action.length).toBeLessThanOrEqual(100); expect(currentAuditAction(action)).toEqual({ action }); }
  });
  it.each([
    ["team.addTeamMember", { action: "team.member_added" }], ["team.removeTeamMember", { action: "team.member_removed" }], ["team.disableTeam", { action: "team.disabled" }],
    ["push.cleanup.12", { action: "push.cleanup", data: { removed: "12" } }],
    ["task.discovery.mode_changed.auto", { action: "task.discovery.mode_changed", data: { mode: "auto" } }],
  ])("translates %s, a name stored before", (stored, current) => { expect(currentAuditAction(stored)).toEqual(current); });
  it("does not guess an unknown name", () => {
    for (const stored of ["", "push.cleanup.x", "task.discovery.mode_changed.other", "constructor"]) expect(currentAuditAction(stored)).toEqual({ action: undefined });
  });
});
