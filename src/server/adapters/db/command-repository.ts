import type { EntityManager } from "@mikro-orm/core";
import type { TaskCommandRepository } from "../../application/ports/persistence";
import type { TaskCommandRecord } from "../../domain/persistence-model";
import { LANE_TOPIC, contextSql, laneSql } from "./conversation-sql";
import { TaskCommandEntity } from "./entities";
import { sentSql } from "./sent-sql";

export class MikroOrmTaskCommandRepository implements TaskCommandRepository {
  constructor(private readonly entityManager: EntityManager) {}
  private query<Row>(sql: string, args: unknown[]) {
    return this.entityManager.getConnection().execute(sql, args, "all", this.entityManager.getTransactionContext()) as unknown as Promise<Row[]>;
  }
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
  async findByIdempotencyKey(organizationId: string, idempotencyKey: string) {
    const entity = await this.entityManager.findOne(TaskCommandEntity, { organizationId, idempotencyKey }, { refresh: true });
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
  async lockMessageId(organizationId: string, agentId: string, messageId: string, { idempotencyKey, taskId, contextId }: { idempotencyKey: string; taskId: string | null; contextId: string | null }) {
    // Two sends with one ID and different idempotency keys have no row in common that could make one wait for the other.
    await this.query("select pg_advisory_xact_lock(hashtext(?))", [`message:${agentId}:${messageId}`]);
    // A client that numbers its messages has one with this ID in each conversation, so only what matters is loaded.
    const here = contextId ? `${contextSql("n.remote_context_id")} = ${contextSql("?")} or ${contextSql("o.remote_context_id")} = ${contextSql("?")}` : taskId ? "true" : "false";
    const rows = await this.query<{ id: string | null; same: boolean }>(`with used as (
        select c.id, c.idempotency_key = ? as same, coalesce(${here}, false) as here, coalesce(n.remote_context_id, '') = '' and coalesce(o.remote_context_id, '') = '' as unclear
        from task_commands c left join tasks n on n.id = c.task_id left join tasks o on o.id = (c.result_json->>'localId')::uuid
        where c.organization_id = ? and c.agent_id = ? and c.message_id = ? and c.action = 'send' and (c.status = 'pending' or ${sentSql("c")}))
      select id, same from used where same or unclear and not here union all select null, false where exists (select 1 from used where here)`,
    [idempotencyKey, ...(contextId ? [contextId, contextId] : []), organizationId, agentId, messageId]);
    const ids = rows.flatMap((row) => row.id ?? []), same = rows.find((row) => row.same)?.id;
    const commands = ids.length ? (await this.entityManager.find(TaskCommandEntity, { id: { $in: ids } }, { refresh: true })).map((command) => this.record(command)) : [];
    return { same: commands.find((command) => command.id === same), used: rows.length > ids.length, unclear: commands.filter((command) => command.id !== same) };
  }
  async messageStored(organizationId: string, agentId: string, messageId: string, { taskId, contextId }: { taskId: string | null; contextId: string | null }) {
    // Each part has an index to start from. An agent belongs to one organization, and naming that too makes PostgreSQL choose another index while it
    // knows nothing about the tables. The tenant is ignored, as where an approval holds a conversation.
    return (await this.query(`select 1 from (
        select id, projection_version from tasks where organization_id = ? and id = ?::uuid
        union all select id, projection_version from tasks where agent_id = ? and ${contextSql("remote_context_id")} = ${contextSql("?")}
      ) t join message_projections m on m.task_id = t.id and m.projection_version = t.projection_version and m.remote_message_id = ? limit 1`,
    [organizationId, taskId, agentId, contextId, messageId])).length > 0;
  }
  async sentSince(taskId: string, moment: Date, { orLeaving = false }: { orLeaving?: boolean } = {}) {
    const sent = `c.action = 'send' and ${sentSql("c")}${orLeaving ? "" : " and c.status <> 'dispatching'"} and coalesce(c.dispatched_at, c.created_at) >= ?`;
    return (await this.query(`select 1 from task_commands c where c.task_id = ? and ${sent}
      union all select 1 from tasks t join outbox_messages q on q.topic = ${LANE_TOPIC} and q.ordering_key = ${laneSql("t.agent_id", `coalesce(${contextSql("t.remote_context_id")}, t.remote_task_id)`)}
        join task_commands c on c.id = q.aggregate_id and (c.task_id is null or exists (select 1 from tasks a where a.id = c.task_id and a.kind = 'message')) where t.id = ? and ${sent} limit 1`, [taskId, moment, taskId, moment])).length > 0;
  }
  async answeredWith(organizationId: string, tenant: string, taskId: string) {
    return await this.entityManager.findOne(TaskCommandEntity, { taskId, organizationId, tenant, action: "send", status: "succeeded" }, { fields: ["id"] }) !== null;
  }
  async update(organizationId: string, id: string, changes: Pick<TaskCommandRecord, "status" | "resultJson" | "lastError" | "updatedAt" | "errorKind" | "taskId" | "dispatchedAt">) {
    await this.entityManager.nativeUpdate(TaskCommandEntity, { organizationId, id }, changes);
  }
  private record(entity: TaskCommandEntity): TaskCommandRecord {
    return { skillId: entity.skillId ?? null, id: entity.id, organizationId: entity.organizationId, agentId: entity.agentId, tenant: entity.tenant,
      action: entity.action, idempotencyKey: entity.idempotencyKey, messageId: entity.messageId,
      payloadDigest: entity.payloadDigest, payloadObjectKey: entity.payloadObjectKey, status: entity.status,
      resultJson: entity.resultJson ?? null, lastError: entity.lastError ?? null, errorKind: entity.errorKind ?? null,
      actorUserId: entity.actorUserId ?? null, taskId: entity.taskId ?? null, dispatchedAt: entity.dispatchedAt ?? null, createdAt: entity.createdAt, updatedAt: entity.updatedAt };
  }
}
