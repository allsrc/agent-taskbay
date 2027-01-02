import { LockMode, type EntityManager } from "@mikro-orm/core";
import { randomUUID } from "node:crypto";
import type { CursorFinish, SyncCursorRepository } from "../../application/ports/reconciliation";
import { terminalTask } from "../../domain/task-state";
import type { SyncCursorRecord, TaskRecord } from "../../domain/persistence-model";
import { AgentEntity, SyncCursorEntity, TaskEntity } from "./entities";
import { TERMINAL_STATES_SQL } from "./task-state-sql";

export class MikroOrmSyncCursorRepository implements SyncCursorRepository {
  constructor(private readonly em: EntityManager) {}
  async sync(task: TaskRecord, now: Date) {
    if (task.kind !== "task" || !task.remoteTaskId) return;
    const stopped = terminalTask(task.state);
    for (const resourceKey of ["", task.id]) {
      await this.em.upsert(SyncCursorEntity, {
        id: randomUUID(), organizationId: task.organizationId, agentId: task.agentId, tenant: task.tenant,
        resourceKey, taskId: resourceKey ? task.id : null, status: resourceKey && stopped ? "stopped" : "pending",
        pageToken: "", availableAt: now, attempts: 0, leaseOwner: null, leaseUntil: null, lastError: null,
        lastSyncedAt: null, createdAt: now, updatedAt: now,
      }, { onConflictFields: ["organizationId", "agentId", "tenant", "resourceKey"], onConflictAction: "ignore", disableIdentityMap: true });
    }
    if (!stopped) {
      // An agent that was gone stopped these. Here it reports about a task that it still works on.
      await this.em.nativeUpdate(SyncCursorEntity, { organizationId: task.organizationId, agentId: task.agentId, tenant: task.tenant, resourceKey: { $in: ["", task.id] }, status: "stopped" },
        { status: "pending", availableAt: now, attempts: 0, lastError: null, updatedAt: now });
      return;
    }
    // A final read is scheduled at most once. Once it is, later observations of the finished task leave the cursor alone.
    const unscheduled = { organizationId: task.organizationId, taskId: task.id, finalReadRequestedAt: null };
    if (!await this.em.count(SyncCursorEntity, unscheduled)) return;
    const released = { leaseOwner: null, leaseUntil: null, lastError: null, updatedAt: now };
    await this.em.nativeUpdate(SyncCursorEntity, unscheduled, await this.hasAppendedArtifacts(task)
      ? { ...released, status: "pending", attempts: 0, availableAt: now, finalReadRequestedAt: now }
      : { ...released, status: "stopped" });
  }
  async resume(organizationId: string, agentId: string, now: Date) {
    await this.em.getConnection().execute(`update sync_cursors y set status = 'pending', available_at = ?, attempts = 0, last_error = null, updated_at = ?
      where y.organization_id = ? and y.agent_id = ? and y.status = 'stopped' and (y.resource_key = '' or exists (select 1 from tasks t where t.id = y.task_id and t.state not in ${TERMINAL_STATES_SQL}))`,
    [now, now, organizationId, agentId], "run", this.em.getTransactionContext());
  }
  /** Only chunked artifacts can be missing or repeating content; anything else arrived whole. */
  private async hasAppendedArtifacts(task: TaskRecord) {
    const rows: unknown[] = await this.em.getConnection().execute(
      `select 1 from task_events where organization_id = ? and task_id = ? and (payload_json->'event'->'artifactUpdate'->>'append' = 'true'
        or payload_json->'event'->'taskArtifactUpdate'->>'append' = 'true') limit 1`,
      [task.organizationId, task.id], "all", this.em.getTransactionContext());
    return rows.length > 0;
  }
  async find(organizationId: string, agentId: string, tenant: string, resourceKey: string) {
    const row = await this.em.findOne(SyncCursorEntity, { organizationId, agentId, tenant, resourceKey }, { refresh: true });
    return row ? this.record(row) : undefined;
  }
  async claim(owner: string, now: Date, until: Date) {
    const row = await this.em.findOne(SyncCursorEntity, {
      $or: [{ status: "pending", availableAt: { $lte: now } }, { status: "syncing", leaseUntil: { $lte: now } }],
    }, { orderBy: { availableAt: "asc", id: "asc" }, lockMode: LockMode.PESSIMISTIC_PARTIAL_WRITE, refresh: true });
    if (!row) return undefined;
    this.em.assign(row, { status: "syncing", leaseOwner: owner, leaseUntil: until, attempts: row.attempts + 1, updatedAt: now });
    await this.em.flush();
    return this.record(row);
  }
  private fence(cursor: SyncCursorRecord, now: Date) {
    return { id: cursor.id, organizationId: cursor.organizationId, status: "syncing" as const, leaseOwner: cursor.leaseOwner, leaseUntil: { $gt: now } };
  }
  async renew(cursor: SyncCursorRecord, now: Date, until: Date) {
    return (await this.em.nativeUpdate(SyncCursorEntity, this.fence(cursor, now), { leaseUntil: until, updatedAt: now })) === 1;
  }
  async finish(cursor: SyncCursorRecord, now: Date, changes: CursorFinish) {
    return (await this.em.nativeUpdate(SyncCursorEntity, this.fence(cursor, now),
      { ...changes, leaseOwner: null, leaseUntil: null, updatedAt: now })) === 1;
  }
  async knownTasks(cursor: SyncCursorRecord): Promise<TaskRecord[]> {
    // A disabled/foreign agent must not make a late read authoritative.
    if (!await this.em.findOne(AgentEntity, { id: cursor.agentId, organizationId: cursor.organizationId, enabled: true }, { refresh: true })) return [];
    const rows = await this.em.find(TaskEntity, { organizationId: cursor.organizationId, agentId: cursor.agentId,
      tenant: cursor.tenant, kind: "task", ...(cursor.taskId ? { id: cursor.taskId } : {}) }, { refresh: true });
    return rows.filter((row) => !terminalTask(row.state) || Boolean(cursor.taskId && cursor.finalReadRequestedAt)).map((row) => ({ ...row,
      remoteTaskId: row.remoteTaskId ?? null, remoteContextId: row.remoteContextId ?? null,
      title: row.title ?? null, ownerUserId: row.ownerUserId ?? null, ownerTeamId: row.ownerTeamId ?? null,
      remoteCreatedAt: row.remoteCreatedAt ?? null, remoteUpdatedAt: row.remoteUpdatedAt ?? null, terminalAt: row.terminalAt ?? null,
    }));
  }
  async taskTenants(organizationId: string, agentId: string) {
    const rows: Array<{ tenant: string }> = await this.em.getConnection().execute(
      "select distinct tenant from tasks where organization_id = ? and agent_id = ? and kind = 'task'", [organizationId, agentId], "all", this.em.getTransactionContext());
    return rows.map((row) => row.tenant);
  }
  async startDiscovery(organizationId: string, agentId: string, tenants: string[], now: Date, reset: boolean) {
    for (const tenant of new Set(tenants)) {
      await this.em.upsert(SyncCursorEntity, {
        id: randomUUID(), organizationId, agentId, tenant, resourceKey: "", taskId: null, status: "pending", pageToken: "", availableAt: now, attempts: 0,
        leaseOwner: null, leaseUntil: null, lastError: null, lastSyncedAt: null, createdAt: now, updatedAt: now,
      }, { onConflictFields: ["organizationId", "agentId", "tenant", "resourceKey"], onConflictAction: "ignore", disableIdentityMap: true });
      if (reset) await this.em.nativeUpdate(SyncCursorEntity, { organizationId, agentId, tenant, resourceKey: "", status: { $in: ["stopped", "unsupported", "pending"] } },
        { status: "pending", pageToken: "", availableAt: now, attempts: 0, lastError: null, sweepStartedAt: null, sweepFound: 0, sweepAfter: null, updatedAt: now });
    }
  }
  async listCursors(organizationId: string, agentId: string) {
    return (await this.em.find(SyncCursorEntity, { organizationId, agentId, resourceKey: "" }, { refresh: true })).map((row) => this.record(row));
  }
  private record(row: SyncCursorEntity): SyncCursorRecord {
    return { ...row, taskId: row.taskId ?? null, leaseOwner: row.leaseOwner ?? null,
      leaseUntil: row.leaseUntil ?? null, lastError: row.lastError ?? null, lastSyncedAt: row.lastSyncedAt ?? null, lastFullSweepAt: row.lastFullSweepAt ?? null,
      sweepStartedAt: row.sweepStartedAt ?? null, sweepFound: row.sweepFound ?? 0, sweepAfter: row.sweepAfter ?? null,
      finalReadRequestedAt: row.finalReadRequestedAt ?? null };
  }
}
