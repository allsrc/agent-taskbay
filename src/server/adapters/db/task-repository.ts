import { LockMode, type EntityManager } from "@mikro-orm/core";
import type { Access } from "../../application/ports/access";
import type { TaskListQuery, TaskRepository } from "../../application/ports/persistence";
import type { ProjectionWork, TouchedKeys } from "../../application/ports/projection";
import type { TaskRecord } from "../../domain/persistence-model";
import { TERMINAL_TASK_STATES, WAITING_TASK_STATES } from "../../domain/task-state";
import { applyProjectionWork, loadProjectionRows, loadProjectionWork, readContentProjection, readLatestPrompt, replaceContentProjection } from "./content-projections";
import { TaskEntity } from "./entities";
import { taskFilter } from "./security-repository";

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

export class MikroOrmTaskRepository implements TaskRepository {
  constructor(private readonly entityManager: EntityManager, private readonly access: Access) {}

  async listContentPage(organizationId: string, limit: number, after?: string) {
    const entities = await this.entityManager.find(TaskEntity, {
      organizationId, $and: [taskFilter(this.access)], ...(after ? { id: { $gt: after } } : {}),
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
    const terminal = [...TERMINAL_TASK_STATES];
    const ids = [...(restriction?.include ? [{ id: { $in: restriction.include } }] : []), ...(restriction?.exclude?.length ? [{ id: { $nin: restriction.exclude } }] : [])];
    const state = filter === "active" || ["mine", "overdue", "unassigned"].includes(filter) ? { $nin: terminal } : filter === "needs-input" ? { $in: [...WAITING_TASK_STATES] } : filter === "done" ? { $in: terminal } : undefined;
    // Ties on updated_at break by id ascending, so the cursor condition mirrors the ordering exactly.
    const position = after ? [{ $or: [{ updatedAt: { $lt: after.updatedAt } }, { updatedAt: after.updatedAt, id: { $gt: after.id } }] }] : [];
    const narrowing = [...ids, ...position, ...(updatedAfter ? [{ updatedAt: { $gt: updatedAfter } }] : [])];
    const entities = await this.entityManager.find(TaskEntity, { organizationId, $and: [taskFilter(this.access), ...narrowing], kind: "task", ...(state ? { state } : {}), ...(origin ? { origin } : {}), ...(contextId ? { remoteContextId: contextId } : {}), ...(agentId ? { agentId } : {}), ...(tenant !== undefined ? { tenant } : {}) }, {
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
      organizationId, $and: [taskFilter(this.access)],
    });
    return entity ? includeContent ? this.withContent(entity) : taskRecord(entity) : undefined;
  }

  async findByRemoteIdentity(identity: {
    organizationId: string;
    agentId: string;
    tenant: string;
    remoteTaskId: string;
  }) {
    const entity = await this.entityManager.findOne(TaskEntity, { ...identity, $and: [taskFilter(this.access)] });
    return entity ? this.withContent(entity) : undefined;
  }

  async findManyByRemoteIds(identity: { organizationId: string; agentId: string; tenant: string; remoteTaskIds: string[] }) {
    if (!identity.remoteTaskIds.length) return [];
    const rows = await this.entityManager.find(TaskEntity, { organizationId: identity.organizationId, agentId: identity.agentId, tenant: identity.tenant,
      remoteTaskId: { $in: identity.remoteTaskIds }, $and: [taskFilter(this.access)] }, { fields: ["id", "remoteTaskId", "state"] });
    return rows.map((row) => ({ id: row.id, remoteTaskId: row.remoteTaskId ?? null, state: row.state }));
  }

  async findUnderOtherTenants({ tenant, ...identity }: { organizationId: string; agentId: string; tenant: string; remoteTaskId: string }) {
    const rows = await this.entityManager.find(TaskEntity, { ...identity, tenant: { $ne: tenant }, $and: [taskFilter(this.access)] }, { fields: ["id", "tenant", "remoteContextId"], orderBy: { createdAt: "asc", id: "asc" } });
    return rows.map((row) => ({ id: row.id, tenant: row.tenant, remoteContextId: row.remoteContextId ?? null }));
  }

  async lockRemoteTask(agentId: string, remoteTaskId: string) {
    // Two rows of one task under different tenants have nothing in common that could make one writer wait for the other.
    await this.entityManager.getConnection().execute("select pg_advisory_xact_lock(hashtext(?))", [`task:${agentId}:${remoteTaskId}`], "all", this.entityManager.getTransactionContext());
  }

  async countDiscovered(organizationId: string, agentId: string) {
    return this.entityManager.count(TaskEntity, { organizationId, agentId, origin: "discovered", $and: [taskFilter(this.access)] });
  }

  async insert(task: TaskRecord) {
    const entity = this.entityManager.create(TaskEntity, task);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return this.withContent(entity);
  }
}
