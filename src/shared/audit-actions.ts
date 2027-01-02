/** Every action an audit entry can record. The console must have a sentence for each (`Record<AuditAction, …>`). */
export const AUDIT_ACTIONS = [
  "session.started", "session.ended", "identity.provisioned", "identity.relinked",
  "member.provisioned", "member.role_changed", "member.deactivated", "member.reactivated",
  "team.created", "team.renamed", "team.disabled", "team.enabled", "team.member_added", "team.member_removed",
  "access.granted", "access.revoked",
  "agent.registered", "agent.removed", "agent.nickname.set", "agent.nickname.cleared", "agent.stream_replay.enabled", "agent.stream_replay.disabled",
  "agent.extension.override", "agent.extension.override.removed", "credential.rotated", "credential.revoked", "push.cleanup",
  "task.discovery.mode_changed", "task.discovery.history_changed", "task.discovery.tracked", "task.discovery.found", "task.discovery.paused",
  "task.send.accepted", "task.send.held", "task.cancel.accepted", "task.cancel.related",
  "task.claimed", "task.released", "task.assigned", "task.due_set", "task.due_cleared", "task.escalated", "task.note_added", "escalation.policy_saved",
  "decision.requested", "decision.revised", "decision.approve", "decision.edit", "decision.reject", "decision.request_changes", "decision.delegate",
  "decision.expired", "decision.superseded", "notification.test_sent",
  "channel.saved", "channel.turned_off", "channel.forgotten", "channel.broken", "channel.restored", "channel.linked", "channel.unlinked", "channel.click_refused",
  "agent.approval_team_changed", "agent.share_action_changed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const RENAMED = new Map<string, AuditAction>([
  ["team.addTeamMember", "team.member_added"], ["team.removeTeamMember", "team.member_removed"], ["team.disableTeam", "team.disabled"],
]);

/** Names that release 1.0.0 stored. Rows are append-only, so they are translated when read. */
export function currentAuditAction(stored: string): { action: AuditAction | undefined; data?: Record<string, string> } {
  const mode = /^task\.discovery\.mode_changed\.(off|browse|auto)$/.exec(stored);
  if (mode) return { action: "task.discovery.mode_changed", data: { mode: mode[1] } };
  const cleaned = /^push\.cleanup\.(\d+)$/.exec(stored);
  if (cleaned) return { action: "push.cleanup", data: { removed: cleaned[1] } };
  return { action: RENAMED.get(stored) ?? AUDIT_ACTIONS.find((action) => action === stored) };
}
