/** Browser-facing shapes returned by /api/audit. Read-only; entries carry no secrets and never note bodies. */
export type AuditGroup = "all" | "approvals" | "ownership" | "commands" | "access";
export interface AuditEntryView {
  key: string; at: string; kind: string; actorUserId: string | null; taskId: string | null; subjectId: string | null;
  data: Record<string, unknown>;
  agentId: string | null;
  /** How the person reached Taskbay. Null for Taskbay itself, an agent, approvals, ownership and notes, and entries of an older release. */
  surface: string | null;
}
export interface AuditPageView {
  entries: AuditEntryView[];
  /** Display names keyed by user ID and membership ID, for people in this organization only. */
  people: Record<string, string>;
  context: Record<string, { title: string | null; agentName: string; state: string }>;
  /** Names of the agents the entries are about, by agent ID. */
  agents: Record<string, { name: string }>;
  next: string | null;
  viewer: { userId: string; membershipId: string; role: string };
}
