import type {
  DecisionExecutionRecord, DecisionRecord, DecisionRequestRecord, DecisionRequestStatus, DecisionRevisionRecord,
} from "../../domain/decision-model";
import type { JsonValue, TaskCommandRecord, TaskRecord } from "../../domain/persistence-model";
import type { LastSignIn, ShareAction } from "../../domain/channel-model";
import type { Actor } from "./actor";
import type { ApprovalGate } from "./approval-gate";
import type { AuditLog } from "./audit-log";
import type { OrganizationRole } from "./identity";
import type { NotificationEvent } from "../../domain/notification-model";
import type { TaskEventRepository, TaskRepository } from "./persistence";

export interface DecisionRequestFilter {
  status?: DecisionRequestStatus;
  taskId?: string;
  ids?: readonly string[];
  assignedMembershipId?: string;
  /** Agent/skill visibility applied in the query before the page limit; omitted means unrestricted. */
  scope?: ReadonlyArray<{ agentId: string; skillId: string | null }>;
}

/** Repository methods run inside the unit-of-work transaction supplied by the caller. */
export interface DecisionRepository {
  /** Locks the request row for the rest of the transaction. */
  lockRequest(organizationId: string, id: string): Promise<DecisionRequestRecord | undefined>;
  findRequest(organizationId: string, id: string): Promise<DecisionRequestRecord | undefined>;
  /** Idempotent on (organization, requestKey): a repeated open returns the original request. */
  insertRequest(request: DecisionRequestRecord, firstRevision: DecisionRevisionRecord): Promise<{ request: DecisionRequestRecord; created: boolean }>;
  /** Persists status, assignment and current revision; revisions and decisions are never updated. */
  updateRequest(request: DecisionRequestRecord): Promise<DecisionRequestRecord>;
  listRequests(organizationId: string, filter: DecisionRequestFilter, limit: number): Promise<DecisionRequestRecord[]>;
  /** The last request that the agent of this task opened, whatever became of it. */
  newestFromAgent(organizationId: string, taskId: string): Promise<DecisionRequestRecord | undefined>;
  /** Open (pending or changes-requested) requests for a task, locked in id order. */
  lockActiveForTask(organizationId: string, taskId: string): Promise<DecisionRequestRecord[]>;
  dueForExpiry(now: Date, limit: number): Promise<DecisionRequestRecord[]>;
  /** Open requests within `windowMs` of expiring that were open at least twice that long and not yet warned. */
  dueForExpiryWarning(now: Date, windowMs: number, limit: number): Promise<DecisionRequestRecord[]>;
  markExpiryWarned(id: string, at: Date): Promise<void>;
  /** Open requests whose task has finished (or no longer exists), oldest first. */
  forFinishedTasks(limit: number): Promise<DecisionRequestRecord[]>;
  /** Executions whose delivery or observed task outcome may still change, oldest first. */
  unsettledExecutions(since: Date, limit: number): Promise<DecisionExecutionRecord[]>;
  decisionById(organizationId: string, id: string): Promise<DecisionRecord | undefined>;
  /** The person who wrote the current version of each request, by request ID. A version the agent wrote is left out. */
  currentAuthors(organizationId: string, requestIds: readonly string[]): Promise<Map<string, string>>;
  revisions(organizationId: string, requestId: string): Promise<DecisionRevisionRecord[]>;
  /** The forms that the agent asked to fill in on this task, where the console finds them too: in the messages that came with a status. */
  askedForms(task: Pick<TaskRecord, "id" | "organizationId" | "projectionVersion">): Promise<Array<Record<string, JsonValue>>>;
  appendRevision(revision: DecisionRevisionRecord): Promise<DecisionRevisionRecord>;
  decisions(organizationId: string, requestId: string): Promise<DecisionRecord[]>;
  findDecisionByKey(organizationId: string, idempotencyKey: string): Promise<DecisionRecord | undefined>;
  insertDecision(decision: DecisionRecord): Promise<DecisionRecord>;
  insertExecution(execution: DecisionExecutionRecord): Promise<DecisionExecutionRecord>;
  findExecutionByDecision(organizationId: string, decisionId: string): Promise<DecisionExecutionRecord | undefined>;
  updateExecution(execution: DecisionExecutionRecord): Promise<DecisionExecutionRecord>;
}

export interface DecisionCommandInput {
  organizationId: string;
  agentId: string;
  tenant: string;
  skillId: string | null;
  idempotencyKey: string;
  messageId: string;
  taskRemoteId: string;
  contextId: string | null;
  text: string;
  data?: Record<string, unknown>;
  /** Explicit message parts (a structured reply); when present they replace `text`. */
  parts?: Array<Record<string, unknown>>;
  /** Binds the dispatched message to the exact approved content so a cooperating agent can verify and echo it. */
  approval: { requestId: string; decisionId: string; revision: number; revisionDigest: string };
}

/** Bound to one actor. Nothing here takes a person as an argument, so no two of them can disagree. */
export interface DecisionPorts {
  /** Who is acting, with the role they hold now rather than the one they came in with. */
  actor: Actor;
  decisions: DecisionRepository;
  /** Only the tasks the actor may read. */
  tasks: { findById(organizationId: string, id: string): Promise<TaskRecord | undefined> };
  /** The task of a request the actor was already allowed to act on, whether or not they may read the task itself. */
  facts: { task(organizationId: string, id: string): Promise<TaskRecord | undefined> };
  /** What the agent of such a task asks, now and at an earlier moment. */
  questions: { tasks: Pick<TaskRepository, "findById" | "latestPrompt">; taskEvents: Pick<TaskEventRepository, "reportedAfter" | "findReportedUntil"> };
  commands: { findById(organizationId: string, id: string): Promise<TaskCommandRecord | undefined> };
  /** Throws an authorization error unless the actor may operate the agent/skill. */
  requireOperate(agentId: string, skillId: string | null): void;
  canRead(agentId: string, skillId: string | null): boolean;
  mayOperate(agentId: string, skillId: string | null): boolean;
  /** The enabled members who may operate the agent (or skill) now; with `only`, just those of them. */
  operators(organizationId: string, target: { agentId: string; skillId: string | null }, only?: readonly string[]): Promise<Array<{ membershipId: string; userId: string; role: OrganizationRole }>>;
  /** The name of a member, also of one who lost access. */
  nameOf(organizationId: string, membershipId: string): Promise<string | undefined>;
  gate: ApprovalGate;
  /** What decides whether this member may decide about this agent in a chat: the agent's name and switch, which is `never` for one that was removed, and when the member last signed in to Taskbay. */
  chat(organizationId: string, agentId: string, membershipId: string): Promise<{ agent: { name: string; shareAction: ShareAction }; signedInAt: LastSignIn }>;
  /** Command intent and outbox row commit with the surrounding transaction. Refused when Taskbay itself is acting. */
  acceptCommand(input: DecisionCommandInput): Promise<TaskCommandRecord>;
  /** Queues a content-free freshness signal in the surrounding transaction so open views re-query. */
  freshen(organizationId: string, taskId: string): Promise<void>;
  /** Queues a notification event in the surrounding transaction; people and wording are decided by the fan-out worker. */
  notify(organizationId: string, event: NotificationEvent): Promise<void>;
  audit: AuditLog;
}

export interface DecisionUnitOfWork {
  /** One transaction. What the actor may do is read inside it. */
  run<T>(actor: Actor, work: (ports: DecisionPorts) => Promise<T>): Promise<T>;
}
