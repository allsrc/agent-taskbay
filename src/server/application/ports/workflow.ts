import type { AssignmentEventRecord, EscalationPolicyRecord, TaskAssignmentRecord, TaskNoteRecord } from "../../domain/workflow-model";
import type { TaskRecord } from "../../domain/persistence-model";
import type { Actor } from "./actor";
import type { AuditLog } from "./audit-log";
import type { NotificationEvent } from "../../domain/notification-model";

export type WorkflowFilter = "mine" | "overdue" | "unassigned";

export interface WorkflowRepository {
  /** Creates the empty assignment row if absent, then locks it for the rest of the transaction. */
  lockAssignment(organizationId: string, taskId: string, now: Date): Promise<TaskAssignmentRecord>;
  findAssignment(organizationId: string, taskId: string): Promise<TaskAssignmentRecord | undefined>;
  saveAssignment(assignment: TaskAssignmentRecord): Promise<TaskAssignmentRecord>;
  assignmentsFor(organizationId: string, taskIds: string[]): Promise<TaskAssignmentRecord[]>;
  /** Task IDs matching a workflow view; unassigned returns the assigned IDs to exclude instead. */
  taskIdsFor(organizationId: string, filter: WorkflowFilter, membershipId: string, now: Date): Promise<string[]>;
  appendEvent(event: AssignmentEventRecord): Promise<AssignmentEventRecord>;
  events(organizationId: string, taskId: string, limit: number): Promise<AssignmentEventRecord[]>;
  /** Idempotent on (organization, noteKey): a repeated submit returns the original note. */
  insertNote(note: TaskNoteRecord): Promise<{ note: TaskNoteRecord; created: boolean }>;
  notes(organizationId: string, taskId: string, limit: number): Promise<TaskNoteRecord[]>;
  /** Unfinished tasks whose due time passed and that were not yet escalated for it. */
  dueForEscalation(now: Date, limit: number): Promise<TaskAssignmentRecord[]>;
  policies(organizationId: string): Promise<EscalationPolicyRecord[]>;
  policyFor(organizationId: string, agentId: string): Promise<EscalationPolicyRecord | undefined>;
  savePolicy(policy: EscalationPolicyRecord): Promise<EscalationPolicyRecord>;
  findPolicy(organizationId: string, agentId: string | null): Promise<EscalationPolicyRecord | undefined>;
}

/** Bound to one actor. Nothing here takes a person as an argument, so no two of them can disagree. */
export interface WorkflowPorts {
  /** Who is acting, with the role they hold now rather than the one they came in with. */
  actor: Actor;
  workflow: WorkflowRepository;
  /** Only the tasks the actor may read. */
  tasks: { findById(organizationId: string, id: string): Promise<TaskRecord | undefined> };
  /** Throws an authorization error unless the actor may operate the agent/skill. */
  requireOperate(agentId: string, skillId: string | null): void;
  /** Whether the organization has this agent, disabled or not. */
  hasAgent(organizationId: string, agentId: string): Promise<boolean>;
  canOperate(organizationId: string, membershipId: string, agentId: string, skillId: string | null): Promise<boolean>;
  /** True when the membership is currently an enabled administrator or operator (agent not considered). */
  isReviewer(organizationId: string, membershipId: string): Promise<boolean>;
  /** Display names keyed by user ID and membership ID, for people in this organization only. */
  names(organizationId: string, userIds: string[], membershipIds: string[]): Promise<Record<string, string>>;
  freshen(organizationId: string, taskId: string): Promise<void>;
  notify(organizationId: string, event: NotificationEvent): Promise<void>;
  audit: AuditLog;
}

export interface WorkflowUnitOfWork {
  /** One transaction. What the actor may do is read inside it. */
  run<T>(actor: Actor, work: (ports: WorkflowPorts) => Promise<T>): Promise<T>;
}
