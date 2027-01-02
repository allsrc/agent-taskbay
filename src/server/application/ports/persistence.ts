import type { ThreadMessage } from "../../../shared/task-types";
import type { ProjectionWork, TouchedKeys } from "./projection";
import type { ShareAction } from "../../domain/channel-model";
import type { TaskDiscoveryMode, TaskOrigin } from "../../domain/discovery-mode";
import type { TaskListCursor } from "../../domain/task-cursor";
import type {
  AgentCardSnapshotRecord,
  AgentRecord,
  OrganizationRecord,
  OutboxMessageRecord,
  TaskEventRecord,
  TaskRecord,
  TaskSummaryRecord,
  TaskCommandRecord,
  SubscriptionRecord,
} from "../../domain/persistence-model";

export interface OrganizationRepository {
  findById(id: string): Promise<OrganizationRecord | undefined>;
  findBySlug(slug: string): Promise<OrganizationRecord | undefined>;
  getOrCreate(organization: OrganizationRecord): Promise<OrganizationRecord>;
}

export interface AgentRepository {
  listByOrganization(organizationId: string): Promise<AgentRecord[]>;
  getOrCreate(agent: AgentRecord): Promise<AgentRecord>;
  /** An agent that is enabled is read again from where it left. */
  updateRegistration(
    organizationId: string,
    id: string,
    registration: Pick<AgentRecord, "source" | "enabled" | "updatedAt">,
  ): Promise<boolean>;
  setStreamReplaysChunks(organizationId: string, id: string, streamReplaysChunks: boolean, now: Date): Promise<boolean>;
  setExtensionOverride(organizationId: string, id: string, extensionOverride: boolean, now: Date): Promise<boolean>;
  /** Sets or clears (null) an agent's nickname. The caller has normalized it and checked it is not taken. */
  setNickname(organizationId: string, id: string, nickname: string | null, now: Date): Promise<boolean>;
  /** Changes an agent's task discovery settings. Rejects an unknown mode or a history outside 0 to 90 days. */
  setTaskDiscovery(
    organizationId: string,
    id: string,
    change: { taskDiscovery?: TaskDiscoveryMode; taskDiscoveryHistoryDays?: number; taskDiscoveryPausedReason?: string | null },
    now: Date,
  ): Promise<boolean>;
  /** Who is told first about an agent's approvals, and how much of them may leave Taskbay. The caller has checked the team. */
  setApprovals(organizationId: string, id: string, change: { approvalTeamId?: string | null; shareAction?: ShareAction }, now: Date): Promise<boolean>;
  updateDiscovery(
    organizationId: string,
    id: string,
    discovery: Pick<AgentRecord, "displayName" | "description" | "protocolSnapshotVersion" | "lastDiscoveryAt" | "lastHealthyAt" | "updatedAt">,
  ): Promise<boolean>;
  findById(
    organizationId: string,
    id: string,
  ): Promise<AgentRecord | undefined>;
  findByCardUrl(
    organizationId: string,
    cardUrl: string,
  ): Promise<AgentRecord | undefined>;
  insert(agent: AgentRecord): Promise<AgentRecord>;
  appendCardSnapshot(
    snapshot: AgentCardSnapshotRecord,
  ): Promise<AgentCardSnapshotRecord>;
  findLatestCardSnapshot(
    agentId: string,
  ): Promise<AgentCardSnapshotRecord | undefined>;
  findLatestExtendedCardSnapshot(organizationId: string, agentId: string): Promise<AgentCardSnapshotRecord | undefined>;
}

/** Filters apply inside the caller's visibility and can only narrow it. `after` replaces `offset`. */
export interface TaskListQuery {
  limit: number;
  offset?: number;
  filter?: string;
  restriction?: { include?: string[]; exclude?: string[] };
  origin?: TaskOrigin;
  contextId?: string;
  agentId?: string;
  /** Not exposed on the HTTP list; used with `contextId` to find the tasks of one context. */
  tenant?: string;
  updatedAfter?: Date;
  after?: TaskListCursor;
}

export interface TaskRepository {
  /** Stable local-ID pagination includes direct Messages, without reading the ledger. */
  listContentPage(organizationId: string, limit: number, after?: string): Promise<TaskRecord[]>;
  /** Called within an ingestion transaction; returns a row locked for projection updates. */
  getOrCreate(task: TaskRecord, /** False leaves the content unread, so the call costs the same for any task. */ includeContent?: boolean): Promise<TaskRecord>;
  /** Replaces the whole projection with `contentJson`. It saves no working state, so the next event replays the ledger once. */
  saveProjection(task: TaskRecord): Promise<TaskRecord>;
  /** The saved working state of a task, or undefined when the ledger has to be replayed. Call it under the task lock. */
  loadProjectionWork(task: TaskRecord): Promise<ProjectionWork | undefined>;
  /** Reads the rows named by `keys` that are not in memory yet. */
  loadProjectionRows(task: TaskRecord, work: ProjectionWork, keys: TouchedKeys): Promise<void>;
  /** Writes what changed: the header, the state and the touched rows, or every row after a full replay. */
  applyProjection(task: TaskRecord, work: ProjectionWork): Promise<void>;
  /** The newest agent message that came with a status: what the agent is asking, when it waits for input. */
  latestPrompt(task: Pick<TaskRecord, "id" | "organizationId" | "projectionVersion">): Promise<ThreadMessage | undefined>;
  /** Workflow views (mine, overdue, unassigned) are active-only and narrowed by task IDs supplied by the caller. */
  listByOrganization(organizationId: string, query: TaskListQuery): Promise<TaskSummaryRecord[]>;
  findById(
    organizationId: string,
    id: string,
    /** Rebuild reads only immutable identity/typed columns, even if content rows are damaged. */
    includeContent?: boolean,
  ): Promise<TaskRecord | undefined>;
  findByRemoteIdentity(identity: {
    organizationId: string;
    agentId: string;
    tenant: string;
    remoteTaskId: string;
  }): Promise<TaskRecord | undefined>;
  /** The stored tasks among these remote IDs for one agent and tenant, restricted to what the caller may see. */
  findManyByRemoteIds(identity: { organizationId: string; agentId: string; tenant: string; remoteTaskIds: string[] }): Promise<Array<Pick<TaskRecord, "id" | "remoteTaskId" | "state">>>;
  /** The rows with this remote ID of the agent under any other tenant, the oldest first, restricted to what the caller may see. Whether they are the same task, `findStoredTask` says. */
  findUnderOtherTenants(identity: { organizationId: string; agentId: string; tenant: string; remoteTaskId: string }): Promise<Array<Pick<TaskRecord, "id" | "tenant" | "remoteContextId">>>;
  /** Until the transaction ends nobody else stores this task of the agent, under whatever tenant. For whoever is about to store it, before it looks for the task. */
  lockRemoteTask(agentId: string, remoteTaskId: string): Promise<void>;
  /** Tasks stored because someone tracked them or automatic discovery found them, of those the caller may see. */
  countDiscovered(organizationId: string, agentId: string): Promise<number>;
  insert(task: TaskRecord): Promise<TaskRecord>;
}

export interface TaskEventRepository {
  readFeed(organizationId: string, taskId: string, after: number, limit: number): Promise<TaskEventRecord[]>;
  appendIfAbsent(event: TaskEventRecord): Promise<boolean>;
  findByTaskId(
    organizationId: string,
    taskId: string,
  ): Promise<TaskEventRecord[]>;
  /** Whether anything about the task was stored after this moment. Events that carry only an artifact do not count, here and below. */
  reportedAfter(organizationId: string, taskId: string, moment: Date): Promise<boolean>;
  /** What was stored about the task up to this moment: enough to tell its state and its messages then. */
  findReportedUntil(organizationId: string, taskId: string, moment: Date): Promise<TaskEventRecord[]>;
}

export interface SubscriptionRepository {
  /** In the ingestion transaction, create/rearm active tasks or stop paused/terminal tasks. */
  sync(task: TaskRecord, now: Date): Promise<void>;
  findByTaskId(organizationId: string, taskId: string): Promise<SubscriptionRecord | undefined>;
  claim(owner: string, now: Date, until: Date): Promise<SubscriptionRecord | undefined>;
  renew(subscription: SubscriptionRecord, now: Date, until: Date): Promise<boolean>;
  finish(subscription: SubscriptionRecord, now: Date, changes: Pick<SubscriptionRecord, "status" | "availableAt" | "lastError">): Promise<boolean>;
}

export interface OutboxRepository {
  /** Must be called inside a transaction. Reclaimed leases are uncertain. */
  /** `perAgent` limits command sends in flight to one agent; cancels are never held back by it. */
  claim(topic: string, owner: string, now: Date, leaseUntil: Date, perAgent?: number): Promise<{ message: OutboxMessageRecord; recovered: boolean } | undefined>;
  renew(id: string, organizationId: string, owner: string, now: Date, until: Date): Promise<boolean>;
  finish(id: string, organizationId: string, owner: string, now: Date, changes: Pick<OutboxMessageRecord, "status" | "availableAt" | "lastError" | "processedAt">): Promise<boolean>;
  enqueue(message: OutboxMessageRecord): Promise<OutboxMessageRecord>;
  findById(
    organizationId: string,
    id: string,
  ): Promise<OutboxMessageRecord | undefined>;
}

export interface TaskCommandRepository {
  getOrCreate(command: TaskCommandRecord): Promise<{ command: TaskCommandRecord; created: boolean }>;
  findById(organizationId: string, id: string): Promise<TaskCommandRecord | undefined>;
  findByIdempotencyKey(organizationId: string, idempotencyKey: string): Promise<TaskCommandRecord | undefined>;
  /** The `send` commands for these message ids on one agent and tenant, in one query. */
  findSendsByMessageIds(organizationId: string, agentId: string, tenant: string, messageIds: string[]): Promise<TaskCommandRecord[]>;
  /** `send` commands for the agent and tenant created at or after `since` that did not succeed (their message may never have reached the task). Newest first. */
  listUnsettledSends(organizationId: string, agentId: string, tenant: string, since: Date, limit: number): Promise<TaskCommandRecord[]>;
  /**
   * The `send` commands that may have brought this message ID to the place where `request` goes, or still may, whatever their tenant. Until the
   * transaction ends nobody else gets an answer for the same ID.
   * - `same`: the one with the same idempotency key.
   * - `used`: one is known to belong there. Nobody can say that of a task without a conversation, so there any counts.
   * - `unclear`: only the message itself may say where it went. Those that are known to belong to another conversation are left out.
   */
  lockMessageId(organizationId: string, agentId: string, messageId: string, request: { idempotencyKey: string; taskId: string | null; contextId: string | null }): Promise<{ same?: TaskCommandRecord; used: boolean; unclear: TaskCommandRecord[] }>;
  /** Whether a message with this ID is stored in the task or in the conversation, whoever wrote it: a person, the agent, or another client of it. */
  messageStored(organizationId: string, agentId: string, messageId: string, where: { taskId: string | null; contextId: string | null }): Promise<boolean>;
  /**
   * Whether a message for this task was sent from this moment on: one that named it or was answered with it, or one that named only its conversation
   * and was answered directly or not at all. One that is still on its way counts only with `orLeaving`, and one that never left does not count.
   */
  sentSince(taskId: string, moment: Date, options?: { orLeaving?: boolean }): Promise<boolean>;
  /** Whether a message that went out under this tenant belongs to this task, because it named the task or was answered with it. */
  answeredWith(organizationId: string, tenant: string, taskId: string): Promise<boolean>;
  update(organizationId: string, id: string, changes: Pick<TaskCommandRecord, "status" | "resultJson" | "lastError" | "updatedAt" | "errorKind" | "taskId" | "dispatchedAt">): Promise<void>;
}
