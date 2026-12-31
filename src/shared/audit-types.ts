/** Browser-facing shapes returned by /api/audit. Read-only; entries carry no secrets and never note bodies. */
export type AuditGroup = "all" | "approvals" | "ownership" | "commands" | "access";
export interface AuditEntryView {
  key: string; at: string; kind: string; actorUserId: string | null; taskId: string | null; subjectId: string | null;
  data: Record<string, unknown>;
  agentId: string | null;
  /** How the person reached Taskbay. Null for Taskbay itself, an agent, ownership and notes, approvals decided in Taskbay, and entries of an older release. */
  surface: string | null;
}
/** `taskId` is the agent's own ID, which names a task without a title. Null for a direct message. */
export interface AuditTaskContext { title: string | null; taskId: string | null; agentName: string; state: string }
export interface AuditPageView {
  entries: AuditEntryView[];
  /** Display names keyed by user ID and membership ID, for people in this organization only. */
  people: Record<string, string>;
  /** The tasks the entries are about, by local task ID. */
  context: Record<string, AuditTaskContext>;
  /** Names of the agents the entries are about, by agent ID. */
  agents: Record<string, { name: string }>;
  next: string | null;
  viewer: { userId: string; membershipId: string; role: string };
}
