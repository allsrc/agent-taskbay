import { taskAccessFilter } from "./security-repository";
import { applyProjectionWork, loadProjectionRows, loadProjectionWork, readContentProjection, readLatestPrompt, replaceContentProjection } from "./content-projections";
import type { ProjectionWork, TouchedKeys } from "../../application/services/projection-work";
import { MikroOrmSyncCursorRepository } from "./sync-repository";
import { MikroOrmPushRepository } from "./push-repository";
import { MikroOrmObjectCatalog } from "./object-catalog";
import { MikroOrmTaskLinkRepository } from "./task-link-repository";
import { LockMode, type EntityManager, type QueryResult } from "@mikro-orm/core";
import { randomUUID } from "node:crypto";
import { DEFAULT_TASK_DISCOVERY_HISTORY_DAYS, DEFAULT_TASK_DISCOVERY_MODE, MAX_TASK_DISCOVERY_HISTORY_DAYS, isTaskDiscoveryMode, type TaskDiscoveryMode } from "../../domain/discovery-mode";
import { observationPaused } from "../../application/services/subscription-state";
import type { EntityManager as SqlEntityManager } from "@mikro-orm/sql";

import type {
  AgentRepository,
  OrganizationRepository,
  OutboxRepository,
  TaskEventRepository,
  TaskRepository,
  TaskListQuery,
  TaskCommandRepository,
  SubscriptionRepository,
} from "../../application/ports/persistence";
import type {
  AgentCardSnapshotRecord,
  AgentRecord,
  OrganizationRecord,
  OutboxMessageRecord,
  TaskEventRecord,
  TaskRecord,
  TaskCommandRecord,
  SubscriptionRecord,
} from "../../domain/persistence-model";
import {
  AgentCardSnapshotEntity,
  AgentEntity,
  OrganizationEntity,
  OutboxMessageEntity,
  TaskEntity,
  TaskEventEntity,
  TaskCommandEntity,
  SubscriptionEntity,
} from "./entities";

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

function taskRecord(entity: TaskEntity): TaskRecord {
  return {
    skillId: entity.skillId ?? null,
    projectionVersion: entity.projectionVersion,
    contentJson: entity.contentJson,
    id: entity.id,
    organizationId: entity.organizationId,
    agentId: entity.agentId,
    tenant: entity.tenant,
    remoteTaskId: entity.remoteTaskId ?? null,
    remoteContextId: entity.remoteContextId ?? null,
    kind: entity.kind,
    state: entity.state,
    title: entity.title ?? null,
    ownerUserId: entity.ownerUserId ?? null,
    ownerTeamId: entity.ownerTeamId ?? null,
    origin: entity.origin ?? "created",
    discoveredAt: entity.discoveredAt ?? null,
    trackedByUserId: entity.trackedByUserId ?? null,
    createdAt: entity.createdAt,
    remoteCreatedAt: entity.remoteCreatedAt ?? null,
    updatedAt: entity.updatedAt,
    remoteUpdatedAt: entity.remoteUpdatedAt ?? null,
    terminalAt: entity.terminalAt ?? null,
    version: entity.version,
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

function outboxMessageRecord(entity: OutboxMessageEntity): OutboxMessageRecord {
  return {
    id: entity.id,
    organizationId: entity.organizationId,
    topic: entity.topic,
    aggregateType: entity.aggregateType,
    aggregateId: entity.aggregateId,
    orderingKey: entity.orderingKey ?? null,
    payloadJson: entity.payloadJson,
    availableAt: entity.availableAt,
    attempts: entity.attempts,
    status: entity.status,
    leaseOwner: entity.leaseOwner ?? null,
    leaseUntil: entity.leaseUntil ?? null,
    lastError: entity.lastError ?? null,
    createdAt: entity.createdAt,
    processedAt: entity.processedAt ?? null,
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
    return (await this.entityManager.nativeUpdate(AgentEntity, { organizationId, id }, registration)) > 0;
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

export class MikroOrmTaskRepository implements TaskRepository {
  constructor(private readonly entityManager: EntityManager) {}

  async listContentPage(organizationId: string, limit: number, after?: string) {
    const entities = await this.entityManager.find(TaskEntity, {
      organizationId, $and: [await taskAccessFilter(this.entityManager)], ...(after ? { id: { $gt: after } } : {}),
    }, { orderBy: { id: "asc" }, limit });
    const records: TaskRecord[] = [];
    for (const entity of entities) records.push(await this.withContent(entity));
    return records;
  }

  private async withContent(entity: TaskEntity): Promise<TaskRecord> {
    const record = taskRecord(entity);
    if (entity.projectionVersion >= 2) {
      record.contentJson = await readContentProjection(this.entityManager, entity.organizationId, entity.id);
      if (!record.contentJson) throw new Error("Active task content projection missing.");
    }
    return record;
  }

  async getOrCreate(task: TaskRecord, includeContent = true) {
    await this.entityManager.upsert(TaskEntity, task, {
      disableIdentityMap: true, onConflictAction: "ignore",
      onConflictFields: task.remoteTaskId === null ? ["id"] : ["agentId", "tenant", "remoteTaskId"],
    });
    const where = task.remoteTaskId === null ? { id: task.id, organizationId: task.organizationId } : {
      organizationId: task.organizationId, agentId: task.agentId, tenant: task.tenant, remoteTaskId: task.remoteTaskId,
    };
    const entity = await this.entityManager.findOneOrFail(TaskEntity, where, {
      lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true,
    });
    return includeContent ? this.withContent(entity) : taskRecord(entity);
  }

  loadProjectionWork(task: TaskRecord) { return loadProjectionWork(this.entityManager, task); }
  loadProjectionRows(task: TaskRecord, work: ProjectionWork, keys: TouchedKeys) { return loadProjectionRows(this.entityManager, task, work, keys); }
  latestPrompt(task: Pick<TaskRecord, "id" | "organizationId" | "projectionVersion">) { return readLatestPrompt(this.entityManager, task); }

  async applyProjection(task: TaskRecord, work: ProjectionWork) {
    const entity = await this.entityManager.findOneOrFail(TaskEntity, { id: task.id, organizationId: task.organizationId });
    await applyProjectionWork(this.entityManager, task, work);
    // Keep the legacy projection solely for explicit schema rollback.
    const { contentJson, ...columns } = task;
    void contentJson;
    this.entityManager.assign(entity, columns);
    await this.entityManager.flush();
  }

  async saveProjection(task: TaskRecord) {
    const entity = await this.entityManager.findOneOrFail(TaskEntity, {
      id: task.id, organizationId: task.organizationId,
    });
    if ((task.projectionVersion ?? 1) >= 2) await replaceContentProjection(this.entityManager, task);
    // Keep the legacy projection solely for explicit schema rollback.
    const { contentJson, ...columns } = task;
    this.entityManager.assign(entity, (task.projectionVersion ?? 1) >= 2 ? columns : { ...columns, contentJson });
    await this.entityManager.flush();
    return this.withContent(entity);
  }

  async listByOrganization(organizationId: string, query: TaskListQuery) {
    const { limit, offset = 0, filter = "all", restriction, origin, contextId, agentId, tenant, updatedAfter, after } = query;
    const terminal = ["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_REJECTED"];
    const ids = [...(restriction?.include ? [{ id: { $in: restriction.include } }] : []), ...(restriction?.exclude?.length ? [{ id: { $nin: restriction.exclude } }] : [])];
    const state = filter === "active" || ["mine", "overdue", "unassigned"].includes(filter) ? { $nin: terminal } : filter === "needs-input" ? { $in: ["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"] } : filter === "done" ? { $in: terminal } : undefined;
    // Ties on updated_at break by id ascending, so the cursor condition mirrors the ordering exactly.
    const position = after ? [{ $or: [{ updatedAt: { $lt: after.updatedAt } }, { updatedAt: after.updatedAt, id: { $gt: after.id } }] }] : [];
    const narrowing = [...ids, ...position, ...(updatedAfter ? [{ updatedAt: { $gt: updatedAfter } }] : [])];
    const entities = await this.entityManager.find(TaskEntity, { organizationId, $and: [await taskAccessFilter(this.entityManager), ...narrowing], kind: "task", ...(state ? { state } : {}), ...(origin ? { origin } : {}), ...(contextId ? { remoteContextId: contextId } : {}), ...(agentId ? { agentId } : {}), ...(tenant !== undefined ? { tenant } : {}) }, {
      orderBy: { updatedAt: "desc", id: "asc" }, limit, ...(after ? {} : { offset }),
      fields: ["id", "organizationId", "agentId", "tenant", "remoteTaskId", "remoteContextId", "kind", "skillId", "state", "title", "createdAt", "updatedAt", "version", "origin"],
    });
    return entities.map((entity) => ({
      id: entity.id, organizationId: entity.organizationId, agentId: entity.agentId,
      tenant: entity.tenant, remoteTaskId: entity.remoteTaskId ?? null, remoteContextId: entity.remoteContextId ?? null,
      kind: entity.kind, skillId: entity.skillId ?? null, state: entity.state, title: entity.title ?? null,
      createdAt: entity.createdAt, updatedAt: entity.updatedAt, version: entity.version, origin: entity.origin ?? "created",
    }));
  }


  async findById(organizationId: string, id: string, includeContent = true) {
    const entity = await this.entityManager.findOne(TaskEntity, {
      id,
      organizationId, $and: [await taskAccessFilter(this.entityManager)],
    });
    return entity ? includeContent ? this.withContent(entity) : taskRecord(entity) : undefined;
  }

  async findByRemoteIdentity(identity: {
    organizationId: string;
    agentId: string;
    tenant: string;
    remoteTaskId: string;
  }) {
    const entity = await this.entityManager.findOne(TaskEntity, { ...identity, $and: [await taskAccessFilter(this.entityManager)] });
    return entity ? this.withContent(entity) : undefined;
  }

  async findManyByRemoteIds(identity: { organizationId: string; agentId: string; tenant: string; remoteTaskIds: string[] }) {
    if (!identity.remoteTaskIds.length) return [];
    const rows = await this.entityManager.find(TaskEntity, { organizationId: identity.organizationId, agentId: identity.agentId, tenant: identity.tenant,
      remoteTaskId: { $in: identity.remoteTaskIds }, $and: [await taskAccessFilter(this.entityManager)] }, { fields: ["id", "remoteTaskId", "state"] });
    return rows.map((row) => ({ id: row.id, remoteTaskId: row.remoteTaskId ?? null, state: row.state }));
  }

  async countDiscovered(organizationId: string, agentId: string) {
    return this.entityManager.count(TaskEntity, { organizationId, agentId, origin: "discovered" });
  }

  async insert(task: TaskRecord) {
    const entity = this.entityManager.create(TaskEntity, task);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return this.withContent(entity);
  }
}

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
}

export class MikroOrmOutboxRepository implements OutboxRepository {
  constructor(private readonly entityManager: EntityManager) {}

  async claim(topic: string, owner: string, now: Date, leaseUntil: Date, perAgent?: number) {
    // One claimer per topic at a time (until commit), so two workers cannot each take a row of the same ordering key.
    const sql = this.entityManager as SqlEntityManager;
    await sql.execute("select pg_advisory_xact_lock(hashtext(?))", [`outbox:${topic}`]);
    // A pending row waits while its key has a row in flight or an older one still queued (including one backing off).
    const [next] = await sql.execute<Array<{ id: string }>>(`select m.id from outbox_messages m where m.topic = ? and (
        (m.status = 'processing' and m.lease_until <= ?) or
        (m.status = 'pending' and m.available_at <= ? and (m.ordering_key is null or not exists (
          select 1 from outbox_messages o where o.topic = m.topic and o.ordering_key = m.ordering_key and o.id <> m.id
            and (o.status = 'processing' or (o.status = 'pending' and (o.created_at, o.id) < (m.created_at, m.id)))))${
          perAgent === undefined ? "" : `
          and not exists (select 1 from task_commands mine where mine.id = m.aggregate_id and mine.action = 'send' and ? <= (
            select count(*) from outbox_messages f join task_commands theirs on theirs.id = f.aggregate_id
            where f.topic = m.topic and f.status = 'processing' and f.lease_until > ? and theirs.agent_id = mine.agent_id
              and theirs.action = 'send'))`}))
      order by m.available_at, m.id limit 1 for update of m skip locked`, [topic, now, now, ...(perAgent === undefined ? [] : [perAgent, now])]);
    const entity = next ? await this.entityManager.findOne(OutboxMessageEntity, { id: next.id }, { refresh: true }) : null;
    if (!entity) return undefined;
    const recovered = entity.status === "processing";
    this.entityManager.assign(entity, { status: "processing", leaseOwner: owner, leaseUntil, attempts: entity.attempts + 1 });
    await this.entityManager.flush();
    return { message: outboxMessageRecord(entity), recovered };
  }

  async renew(id: string, organizationId: string, owner: string, now: Date, until: Date) {
    return (await this.entityManager.nativeUpdate(OutboxMessageEntity,
      { id, organizationId, status: "processing", leaseOwner: owner, leaseUntil: { $gt: now } }, { leaseUntil: until })) === 1;
  }

  async finish(id: string, organizationId: string, owner: string, now: Date, changes: Pick<OutboxMessageRecord, "status" | "availableAt" | "lastError" | "processedAt">) {
    return (await this.entityManager.nativeUpdate(OutboxMessageEntity,
      { id, organizationId, status: "processing", leaseOwner: owner, leaseUntil: { $gt: now } },
      { ...changes, leaseOwner: null, leaseUntil: null })) === 1;
  }

  async enqueue(message: OutboxMessageRecord) {
    const entity = this.entityManager.create(OutboxMessageEntity, message);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return outboxMessageRecord(entity);
  }

  async findById(organizationId: string, id: string) {
    const entity = await this.entityManager.findOne(OutboxMessageEntity, {
      id,
      organizationId,
    });
    return entity ? outboxMessageRecord(entity) : undefined;
  }
}

export class MikroOrmTaskCommandRepository implements TaskCommandRepository {
  constructor(private readonly entityManager: EntityManager) {}
  async getOrCreate(input: TaskCommandRecord) {
    await this.entityManager.upsert(TaskCommandEntity, input, {
      onConflictFields: ["organizationId", "idempotencyKey"], onConflictAction: "ignore",
    });
    const entity = await this.entityManager.findOneOrFail(TaskCommandEntity,
      { organizationId: input.organizationId, idempotencyKey: input.idempotencyKey }, { refresh: true });
    return { command: this.record(entity), created: entity.id === input.id };
  }
  async findById(organizationId: string, id: string) {
    const entity = await this.entityManager.findOne(TaskCommandEntity, { organizationId, id }, { refresh: true });
    return entity ? this.record(entity) : undefined;
  }
  async findSendsByMessageIds(organizationId: string, agentId: string, tenant: string, messageIds: string[]) {
    if (!messageIds.length) return [];
    const rows = await this.entityManager.find(TaskCommandEntity, { organizationId, agentId, tenant, action: "send", messageId: { $in: messageIds } }, { refresh: true });
    return rows.map((row) => this.record(row));
  }
  async listUnsettledSends(organizationId: string, agentId: string, tenant: string, since: Date, limit: number) {
    const rows = await this.entityManager.find(TaskCommandEntity,
      { organizationId, agentId, tenant, action: "send", createdAt: { $gte: since }, status: { $ne: "succeeded" } },
      { orderBy: { createdAt: "desc" }, limit, refresh: true });
    return rows.map((row) => this.record(row));
  }
  async update(organizationId: string, id: string, changes: Pick<TaskCommandRecord, "status" | "resultJson" | "lastError" | "updatedAt"> & { errorKind?: string | null }) {
    await this.entityManager.nativeUpdate(TaskCommandEntity, { organizationId, id }, changes);
  }
  private record(entity: TaskCommandEntity): TaskCommandRecord {
    return { skillId: entity.skillId ?? null, id: entity.id, organizationId: entity.organizationId, agentId: entity.agentId, tenant: entity.tenant,
      action: entity.action, idempotencyKey: entity.idempotencyKey, messageId: entity.messageId,
      payloadDigest: entity.payloadDigest, payloadObjectKey: entity.payloadObjectKey, status: entity.status,
      resultJson: entity.resultJson ?? null, lastError: entity.lastError ?? null, errorKind: entity.errorKind ?? null, createdAt: entity.createdAt, updatedAt: entity.updatedAt };
  }
}

export class MikroOrmSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly entityManager: EntityManager) {}
  async sync(task: TaskRecord, now: Date) {
    if (task.kind !== "task" || !task.remoteTaskId) return;
    const paused = observationPaused(task.state);
    await this.entityManager.upsert(SubscriptionEntity, {
      id: randomUUID(), organizationId: task.organizationId, taskId: task.id, status: paused ? "stopped" : "pending",
      availableAt: now, attempts: 0, leaseOwner: null, leaseUntil: null, lastError: null, createdAt: now, updatedAt: now,
    }, { onConflictFields: ["taskId"], onConflictAction: "ignore", disableIdentityMap: true });
    if (paused) {
      await this.entityManager.nativeUpdate(SubscriptionEntity, { organizationId: task.organizationId, taskId: task.id },
        { status: "stopped", leaseOwner: null, leaseUntil: null, lastError: null, updatedAt: now });
    } else {
      // A reply re-arms a paused subscription without stealing an active lease.
      await this.entityManager.nativeUpdate(SubscriptionEntity, { organizationId: task.organizationId, taskId: task.id, status: "stopped" },
        { status: "pending", availableAt: now, attempts: 0, lastError: null, updatedAt: now });
    }
  }
  async findByTaskId(organizationId: string, taskId: string) {
    const entity = await this.entityManager.findOne(SubscriptionEntity, { organizationId, taskId }, { refresh: true });
    return entity ? this.record(entity) : undefined;
  }
  async claim(owner: string, now: Date, until: Date) {
    const entity = await this.entityManager.findOne(SubscriptionEntity, {
      $or: [{ status: "pending", availableAt: { $lte: now } }, { status: "streaming", leaseUntil: { $lte: now } }],
    }, { orderBy: { availableAt: "asc", id: "asc" }, lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE, refresh: true });
    if (!entity) return undefined;
    this.entityManager.assign(entity, { status: "streaming", leaseOwner: owner, leaseUntil: until, attempts: entity.attempts + 1, updatedAt: now });
    await this.entityManager.flush();
    return this.record(entity);
  }
  async renew(lease: SubscriptionRecord, now: Date, until: Date) {
    return (await this.entityManager.nativeUpdate(SubscriptionEntity,
      { id: lease.id, organizationId: lease.organizationId, status: "streaming", leaseOwner: lease.leaseOwner, leaseUntil: { $gt: now } },
      { leaseUntil: until, updatedAt: now })) === 1;
  }
  async finish(lease: SubscriptionRecord, now: Date, changes: Pick<SubscriptionRecord, "status" | "availableAt" | "lastError">) {
    return (await this.entityManager.nativeUpdate(SubscriptionEntity,
      { id: lease.id, organizationId: lease.organizationId, status: "streaming", leaseOwner: lease.leaseOwner, leaseUntil: { $gt: now } },
      { ...changes, leaseOwner: null, leaseUntil: null, updatedAt: now })) === 1;
  }
  private record(entity: SubscriptionEntity): SubscriptionRecord {
    return { id: entity.id, organizationId: entity.organizationId, taskId: entity.taskId, status: entity.status,
      availableAt: entity.availableAt, attempts: entity.attempts, leaseOwner: entity.leaseOwner ?? null, leaseUntil: entity.leaseUntil ?? null,
      lastError: entity.lastError ?? null, createdAt: entity.createdAt, updatedAt: entity.updatedAt };
  }
}

export function createPersistenceRepositories(entityManager: EntityManager) {
  return {
    organizations: new MikroOrmOrganizationRepository(entityManager),
    agents: new MikroOrmAgentRepository(entityManager),
    tasks: new MikroOrmTaskRepository(entityManager),
    taskLinks: new MikroOrmTaskLinkRepository(entityManager),
    taskEvents: new MikroOrmTaskEventRepository(entityManager),
    outbox: new MikroOrmOutboxRepository(entityManager),
    commands: new MikroOrmTaskCommandRepository(entityManager),
    objects: new MikroOrmObjectCatalog(entityManager),
    subscriptions: new MikroOrmSubscriptionRepository(entityManager),
    push: new MikroOrmPushRepository(entityManager),
    syncCursors: new MikroOrmSyncCursorRepository(entityManager),
  };
}
