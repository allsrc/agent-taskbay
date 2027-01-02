import type { EntityManager, QueryResult } from "@mikro-orm/core";
import type { EntityManager as SqlEntityManager } from "@mikro-orm/sql";
import type { Access } from "../../application/ports/access";
import type { AgentRepository, OrganizationRepository, TaskEventRepository, TaskRepository } from "../../application/ports/persistence";
import type { TaskLinkRepository } from "../../application/ports/task-links";
import { SHARE_ACTIONS, type ShareAction } from "../../domain/channel-model";
import { DEFAULT_TASK_DISCOVERY_HISTORY_DAYS, DEFAULT_TASK_DISCOVERY_MODE, MAX_TASK_DISCOVERY_HISTORY_DAYS, isTaskDiscoveryMode, type TaskDiscoveryMode } from "../../domain/discovery-mode";
import type { AgentCardSnapshotRecord, AgentRecord, OrganizationRecord, TaskEventRecord } from "../../domain/persistence-model";
import { MikroOrmTaskCommandRepository } from "./command-repository";
import { AgentCardSnapshotEntity, AgentEntity, OrganizationEntity, TaskEventEntity } from "./entities";
import { MikroOrmObjectCatalog } from "./object-catalog";
import { MikroOrmOutboxRepository } from "./outbox-repository";
import { MikroOrmPushRepository } from "./push-repository";
import { MikroOrmSubscriptionRepository } from "./subscription-repository";
import { MikroOrmSyncCursorRepository } from "./sync-repository";
import { MikroOrmTaskLinkRepository } from "./task-link-repository";
import { MikroOrmTaskRepository } from "./task-repository";

function organizationRecord(entity: OrganizationEntity): OrganizationRecord {
  return {
    id: entity.id,
    slug: entity.slug,
    name: entity.name,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}

function agentRecord(entity: AgentEntity): AgentRecord {
  return {
    id: entity.id,
    organizationId: entity.organizationId,
    cardUrl: entity.cardUrl,
    source: entity.source,
    enabled: entity.enabled,
    displayName: entity.displayName ?? null,
    nickname: entity.nickname ?? null,
    description: entity.description ?? null,
    protocolSnapshotVersion: entity.protocolSnapshotVersion ?? null,
    lastDiscoveryAt: entity.lastDiscoveryAt ?? null,
    lastHealthyAt: entity.lastHealthyAt ?? null,
    extensionOverride: entity.extensionOverride ?? false,
    streamReplaysChunks: entity.streamReplaysChunks ?? false,
    taskDiscovery: entity.taskDiscovery ?? DEFAULT_TASK_DISCOVERY_MODE,
    taskDiscoveryHistoryDays: entity.taskDiscoveryHistoryDays ?? DEFAULT_TASK_DISCOVERY_HISTORY_DAYS,
    taskDiscoveryPausedReason: entity.taskDiscoveryPausedReason ?? null,
    approvalTeamId: entity.approvalTeamId ?? null,
    // A value this release does not know shares nothing.
    shareAction: SHARE_ACTIONS.includes(entity.shareAction) ? entity.shareAction : "never",
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}

function agentCardSnapshotRecord(
  entity: AgentCardSnapshotEntity,
): AgentCardSnapshotRecord {
  return {
    kind: entity.kind,
    id: entity.id,
    agentId: entity.agentId,
    fetchedAt: entity.fetchedAt,
    resolvedCardUrl: entity.resolvedCardUrl ?? null,
    rawCardJson: entity.rawCardJson,
    normalizedCardJson: entity.normalizedCardJson,
    complianceJson: entity.complianceJson,
    signatureStatus: entity.signatureStatus,
    digest: entity.digest,
  };
}

function taskEventRecord(entity: TaskEventEntity): TaskEventRecord {
  return {
    sequence: entity.sequence,
    id: entity.id,
    organizationId: entity.organizationId,
    agentId: entity.agentId,
    taskId: entity.taskId,
    source: entity.source,
    eventKind: entity.eventKind,
    receivedAt: entity.receivedAt,
    remoteTimestamp: entity.remoteTimestamp ?? null,
    sourceKey: entity.sourceKey,
    payloadDigest: entity.payloadDigest,
    payloadJson: entity.payloadJson,
    sessionId: entity.sessionId ?? null,
    requestId: entity.requestId ?? null,
    traceId: entity.traceId ?? null,
    projectionVersion: entity.projectionVersion,
  };
}

export class MikroOrmOrganizationRepository implements OrganizationRepository {
  constructor(private readonly entityManager: EntityManager) {}

  async findById(id: string) {
    const entity = await this.entityManager.findOne(OrganizationEntity, { id });
    return entity ? organizationRecord(entity) : undefined;
  }

  async findBySlug(slug: string) {
    const entity = await this.entityManager.findOne(OrganizationEntity, {
      slug,
    });
    return entity ? organizationRecord(entity) : undefined;
  }

  async getOrCreate(organization: OrganizationRecord) {
    await this.entityManager.upsert(OrganizationEntity, organization, {
      disableIdentityMap: true,
      onConflictAction: "ignore",
      onConflictFields: ["slug"],
    });
    const entity = await this.entityManager.findOneOrFail(
      OrganizationEntity,
      { slug: organization.slug },
      { refresh: true },
    );
    return organizationRecord(entity);
  }
}

export class MikroOrmAgentRepository implements AgentRepository {
  constructor(private readonly entityManager: EntityManager) {}

  async listByOrganization(organizationId: string) {
    const entities = await this.entityManager.find(
      AgentEntity,
      { organizationId },
      { orderBy: { createdAt: "asc", id: "asc" }, refresh: true },
    );
    return entities.map(agentRecord);
  }

  async getOrCreate(agent: AgentRecord) {
    await this.entityManager.upsert(AgentEntity, agent, {
      disableIdentityMap: true,
      onConflictAction: "ignore",
      onConflictFields: ["organizationId", "cardUrl"],
    });
    const entity = await this.entityManager.findOneOrFail(
      AgentEntity,
      { organizationId: agent.organizationId, cardUrl: agent.cardUrl },
      { refresh: true },
    );
    return agentRecord(entity);
  }

  async updateRegistration(
    organizationId: string,
    id: string,
    registration: Pick<AgentRecord, "source" | "enabled" | "updatedAt">,
  ) {
    const found = (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, registration)) > 0;
    if (found && registration.enabled) await new MikroOrmSyncCursorRepository(this.entityManager).resume(organizationId, id, registration.updatedAt);
    return found;
  }

  async setStreamReplaysChunks(organizationId: string, id: string, streamReplaysChunks: boolean, now: Date) {
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, { streamReplaysChunks, updatedAt: now })) > 0;
  }

  async setExtensionOverride(organizationId: string, id: string, extensionOverride: boolean, now: Date) {
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, { extensionOverride, updatedAt: now })) > 0;
  }

  async setNickname(organizationId: string, id: string, nickname: string | null, now: Date) {
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, { nickname, updatedAt: now })) > 0;
  }

  async setTaskDiscovery(
    organizationId: string,
    id: string,
    change: { taskDiscovery?: TaskDiscoveryMode; taskDiscoveryHistoryDays?: number; taskDiscoveryPausedReason?: string | null },
    now: Date,
  ) {
    if (change.taskDiscovery !== undefined && !isTaskDiscoveryMode(change.taskDiscovery)) throw new Error("Invalid task discovery mode.");
    const days = change.taskDiscoveryHistoryDays;
    if (days !== undefined && (!Number.isInteger(days) || days < 0 || days > MAX_TASK_DISCOVERY_HISTORY_DAYS))
      throw new Error(`Task discovery history must be a whole number of days from 0 to ${MAX_TASK_DISCOVERY_HISTORY_DAYS}.`);
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, { ...change, updatedAt: now })) > 0;
  }

  async setApprovals(organizationId: string, id: string, change: { approvalTeamId?: string | null; shareAction?: ShareAction }, now: Date) {
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, { ...change, updatedAt: now })) > 0;
  }

  async updateDiscovery(
    organizationId: string,
    id: string,
    discovery: Pick<AgentRecord, "displayName" | "description" | "protocolSnapshotVersion" | "lastDiscoveryAt" | "lastHealthyAt" | "updatedAt">,
  ) {
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, discovery)) > 0;
  }

  async findById(organizationId: string, id: string) {
    const entity = await this.entityManager.findOne(AgentEntity, {
      id,
      organizationId,
    });
    return entity ? agentRecord(entity) : undefined;
  }

  async findByCardUrl(organizationId: string, cardUrl: string) {
    const entity = await this.entityManager.findOne(AgentEntity, {
      cardUrl,
      organizationId,
    });
    return entity ? agentRecord(entity) : undefined;
  }

  async insert(agent: AgentRecord) {
    const entity = this.entityManager.create(AgentEntity, agent);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return agentRecord(entity);
  }

  async appendCardSnapshot(snapshot: AgentCardSnapshotRecord) {
    const entity = this.entityManager.create(AgentCardSnapshotEntity, snapshot);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return agentCardSnapshotRecord(entity);
  }

  async findLatestCardSnapshot(agentId: string) {
    const entity = await this.entityManager.findOne(
      AgentCardSnapshotEntity,
      { agentId, kind: "public" },
      { orderBy: { fetchedAt: "desc" } },
    );
    return entity ? agentCardSnapshotRecord(entity) : undefined;
  }

  async findLatestExtendedCardSnapshot(organizationId: string, agentId: string) {
    const agent = await this.findById(organizationId, agentId);
    if (!agent?.enabled) return undefined;
    const entity = await this.entityManager.findOne(AgentCardSnapshotEntity,
      { agentId, kind: "extended" }, { orderBy: { fetchedAt: "desc" } });
    return entity ? agentCardSnapshotRecord(entity) : undefined;
  }
}

/** Events that carry only a piece of an artifact. A long stream has thousands of them. */
const ARTIFACT_EVENTS = ["artifactUpdate", "taskArtifactUpdate"];

export class MikroOrmTaskEventRepository implements TaskEventRepository {
  constructor(private readonly entityManager: EntityManager) {}

  async readFeed(organizationId: string, taskId: string, after: number, limit: number) {
    const rows = await this.entityManager.find(TaskEventEntity, { organizationId, taskId, sequence: { $gt: after } },
      { orderBy: { sequence: "asc" }, limit });
    return rows.map(taskEventRecord);
  }

  async appendIfAbsent(event: TaskEventRecord) {
    const sqlEntityManager = this.entityManager as SqlEntityManager;
    const result = await sqlEntityManager
      .createQueryBuilder(TaskEventEntity)
      .insert(event)
      .onConflict(["taskId", "source", "sourceKey"])
      .ignore()
      .execute<QueryResult>("run");
    return result.affectedRows > 0;
  }

  async findByTaskId(organizationId: string, taskId: string) {
    const entities = await this.entityManager.find(
      TaskEventEntity,
      { organizationId, taskId },
      { orderBy: { sequence: "asc" } },
    );
    return entities.map(taskEventRecord);
  }

  async reportedAfter(organizationId: string, taskId: string, moment: Date) {
    return await this.entityManager.findOne(TaskEventEntity, { organizationId, taskId, receivedAt: { $gt: moment }, eventKind: { $nin: ARTIFACT_EVENTS } }, { fields: ["id"] }) !== null;
  }

  async findReportedUntil(organizationId: string, taskId: string, moment: Date) {
    const rows = await this.entityManager.find(TaskEventEntity, { organizationId, taskId, receivedAt: { $lte: moment }, eventKind: { $nin: ARTIFACT_EVENTS } }, { orderBy: { sequence: "asc" } });
    return rows.map(taskEventRecord);
  }
}

/** Everything that is kept per organization without regard to who asks. The caller checks access first. */
function plainRepositories(entityManager: EntityManager) {
  return {
    organizations: new MikroOrmOrganizationRepository(entityManager),
    agents: new MikroOrmAgentRepository(entityManager),
    taskEvents: new MikroOrmTaskEventRepository(entityManager),
    outbox: new MikroOrmOutboxRepository(entityManager),
    commands: new MikroOrmTaskCommandRepository(entityManager),
    objects: new MikroOrmObjectCatalog(entityManager),
    subscriptions: new MikroOrmSubscriptionRepository(entityManager),
    push: new MikroOrmPushRepository(entityManager),
    syncCursors: new MikroOrmSyncCursorRepository(entityManager),
  };
}
type PlainRepositories = ReturnType<typeof plainRepositories>;

/** `access` decides which tasks are visible. Without one there are no task repositories at all, so forgetting it does not compile. */
export function createPersistenceRepositories(entityManager: EntityManager): PlainRepositories;
export function createPersistenceRepositories(entityManager: EntityManager, access: Access): PlainRepositories & { tasks: TaskRepository; taskLinks: TaskLinkRepository };
export function createPersistenceRepositories(entityManager: EntityManager, access?: Access) {
  const repositories = plainRepositories(entityManager);
  return access ? { ...repositories, tasks: new MikroOrmTaskRepository(entityManager, access), taskLinks: new MikroOrmTaskLinkRepository(entityManager, access) } : repositories;
}
