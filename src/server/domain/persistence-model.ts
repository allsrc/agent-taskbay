import type { ShareAction } from "./channel-model";
import type { TaskDiscoveryMode, TaskOrigin } from "./discovery-mode";
export type JsonPrimitive = boolean | number | string | null;
export type JsonValue =
  | JsonPrimitive
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface OrganizationRecord {
  id: string;
  slug: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentRecord {
  /** An administrator allowed sending to this agent although its card requires an extension Taskbay does not support. */
  extensionOverride?: boolean;
  /** The agent sends earlier chunks again when a stream is reopened, so identical chunks across connections are one. */
  streamReplaysChunks?: boolean;
  /** How tasks started outside Taskbay are found; absent means the default (`browse`). */
  taskDiscovery?: TaskDiscoveryMode;
  /** Automatic discovery only: finished tasks older than this many days are not stored. Absent means the default (7). */
  taskDiscoveryHistoryDays?: number;
  /** Set when automatic discovery stopped itself (for example at its limit); null when it is running. */
  taskDiscoveryPausedReason?: string | null;
  /** The team that is told first about its approvals. Absent or null means everyone who may review. */
  approvalTeamId?: string | null;
  /** How much of its approvals may be shown outside Taskbay. Absent means the default (`never`). */
  shareAction?: ShareAction;
  id: string;
  organizationId: string;
  cardUrl: string;
  source: "env" | "managed";
  enabled: boolean;
  displayName: string | null;
  /** The administrator's own name for this registration; shown instead of the card name when set. Absent or null means none. */
  nickname?: string | null;
  description: string | null;
  protocolSnapshotVersion: string | null;
  lastDiscoveryAt: Date | null;
  lastHealthyAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AgentCardSnapshotRecord {
  /** Older callers omit this and write a public snapshot. */
  kind?: "public" | "extended";
  id: string;
  agentId: string;
  fetchedAt: Date;
  resolvedCardUrl: string | null;
  rawCardJson: JsonValue;
  normalizedCardJson: JsonValue;
  complianceJson: JsonValue;
  signatureStatus: string;
  digest: string;
}

export interface TaskRecord {
  skillId?: string | null;
  /** Absent means `created`. */
  origin?: TaskOrigin;
  discoveredAt?: Date | null;
  /** The person who tracked a discovered task; null when automatic discovery found it. */
  trackedByUserId?: string | null;
  /** The task row's start, kept for reference. */
  /** Active content projector; absent on legacy callers means version 1. */
  projectionVersion?: number;
  contentJson?: JsonValue;
  id: string;
  organizationId: string;
  agentId: string;
  tenant: string;
  remoteTaskId: string | null;
  remoteContextId: string | null;
  kind: string;
  state: string;
  title: string | null;
  ownerUserId: string | null;
  ownerTeamId: string | null;
  createdAt: Date;
  remoteCreatedAt: Date | null;
  updatedAt: Date;
  remoteUpdatedAt: Date | null;
  terminalAt: Date | null;
  version: number;
}

export type TaskSummaryRecord = Pick<TaskRecord, "id" | "organizationId" | "agentId" | "tenant" | "remoteTaskId" | "remoteContextId" | "kind" | "skillId" | "state" | "title" | "createdAt" | "updatedAt" | "version" | "origin">;

export interface TaskLinkRecord {
  id: string;
  organizationId: string;
  fromTaskId: string;
  toTaskId: string;
  kind: "references";
  createdAt: Date;
}

export type TaskEventSource =
  | "stream"
  | "webhook"
  | "reconcile"
  | "command_response"
  | "import";

export interface TaskEventRecord {
  /** Database-generated feed cursor, allocated under the task ingestion lock. */
  sequence?: number;
  id: string;
  organizationId: string;
  agentId: string;
  taskId: string;
  source: TaskEventSource;
  eventKind: string;
  receivedAt: Date;
  remoteTimestamp: Date | null;
  sourceKey: string;
  payloadDigest: string;
  payloadJson: JsonValue;
  sessionId: string | null;
  requestId: string | null;
  traceId: string | null;
  projectionVersion: number;
}

export type SubscriptionStatus = "pending" | "streaming" | "stopped";
export interface SubscriptionRecord {
  id: string;
  organizationId: string;
  taskId: string;
  status: SubscriptionStatus;
  availableAt: Date;
  attempts: number;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type OutboxStatus = "pending" | "processing" | "processed" | "failed";

export type CommandStatus = "pending" | "dispatching" | "succeeded" | "failed" | "uncertain" | "rejected";
export interface TaskCommandRecord {
  skillId?: string | null;
  id: string;
  organizationId: string;
  agentId: string;
  tenant: string;
  action: "send" | "cancelTask";
  idempotencyKey: string;
  messageId: string;
  payloadDigest: string;
  payloadObjectKey: string;
  status: CommandStatus;
  resultJson: JsonValue | null;
  lastError: string | null;
  /** Set when the status is `rejected`: why the agent refused (see `RemoteErrorKind`). */
  errorKind?: string | null;
  /** The person who sent it. Null for commands of an older release that left no audit fact. */
  actorUserId?: string | null;
  /** The task it belongs to, by local ID: the one the message named, else the one that answered. */
  taskId?: string | null;
  /** When it was last handed over to be sent: it can wait in the queue for a while first. Null until then, and for commands of an older release. */
  dispatchedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OutboxMessageRecord {
  id: string;
  organizationId: string;
  topic: string;
  aggregateType: string;
  aggregateId: string;
  /** Rows of one topic that share a key are claimed one at a time, oldest first. */
  orderingKey?: string | null;
  payloadJson: JsonValue;
  availableAt: Date;
  attempts: number;
  status: OutboxStatus;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  lastError: string | null;
  createdAt: Date;
  processedAt: Date | null;
}

export type PushStatus = "pending" | "registering" | "active" | "deleting" | "deleted" | "failed";
export interface PushRegistrationRecord {
  id: string;
  organizationId: string;
  taskId: string;
  status: PushStatus;
  desired: boolean;
  availableAt: Date;
  attempts: number;
  leaseOwner: string | null;
  leaseUntil: Date | null;
  lastError: string | null;
  rateWindow: Date;
  rateCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** resourceKey is empty for a scoped list sweep, otherwise the local task UUID. */
export interface SyncCursorRecord {
  id: string; organizationId: string; agentId: string; tenant: string;
  resourceKey: string; taskId: string | null;
  status: "pending" | "syncing" | "stopped" | "unsupported";
  pageToken: string; availableAt: Date; attempts: number;
  leaseOwner: string | null; leaseUntil: Date | null; lastError: string | null;
  /** When the last read whose result was used began. What the agent did later may be missing from it. */
  lastSyncedAt: Date | null; createdAt: Date; updatedAt: Date;
  /** Automatic discovery: when the whole agent was last listed without a time filter. */
  lastFullSweepAt?: Date | null;
  /** Automatic discovery: when the sweep in progress began, how many tasks it has stored, and the time filter it uses (null: it lists everything). */
  sweepStartedAt?: Date | null;
  sweepFound?: number;
  sweepAfter?: Date | null;
  /** When the one-time read of a finished task was scheduled; null if none was needed. Set once and never cleared. */
  finalReadRequestedAt?: Date | null;
}
