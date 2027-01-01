import type { EntityManager } from "@mikro-orm/core";
import { HELD_KINDS } from "../../application/ports/command-dispatch";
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
  async lockMessageId(organizationId: string, agentId: string, messageId: string) {
    // Two sends with one ID and different idempotency keys have no row in common that could make one wait for the other.
    await this.query("select pg_advisory_xact_lock(hashtext(?))", [`message:${agentId}:${messageId}`]);
    const rows = await this.query<{ id: string; named: string | null; answered: string | null }>(`select c.id, n.remote_context_id as named, o.remote_context_id as answered
      from task_commands c left join tasks n on n.id = c.task_id left join tasks o on o.id = (c.result_json->>'localId')::uuid
      where c.organization_id = ? and c.agent_id = ? and c.message_id = ? and c.action = 'send'
        and not (c.status = 'failed' or c.status = 'rejected' and coalesce(c.error_kind, '') in (${HELD_KINDS.map(() => "?").join(", ")}))`, [organizationId, agentId, messageId, ...HELD_KINDS]);
    const commands = rows.length ? await this.entityManager.find(TaskCommandEntity, { id: { $in: rows.map((row) => row.id) } }, { refresh: true }) : [];
    const contexts = new Map(rows.map((row) => [row.id, [row.named, row.answered].filter((id): id is string => Boolean(id))]));
    return commands.map((command) => ({ command: this.record(command), contextIds: contexts.get(command.id)! }));
  }
  async messageStored(organizationId: string, agentId: string, messageId: string, { taskId, contextId }: { taskId: string | null; contextId: string | null }) {
    // Each part has an index to start from. The tenant is ignored, as where an approval holds a conversation.
    return (await this.query(`select 1 from (
        select id, projection_version from tasks where organization_id = ? and id = ?::uuid
        union all select id, projection_version from tasks where organization_id = ? and agent_id = ? and ${contextSql("remote_context_id")} = ${contextSql("?")}
      ) t join message_projections m on m.task_id = t.id and m.projection_version = t.projection_version and m.remote_message_id = ? limit 1`,
    [organizationId, taskId, organizationId, agentId, contextId, messageId])).length > 0;
  }
  async sentSince(taskId: string, moment: Date) {
    const sent = `c.action = 'send' and ${sentSql("c")} and c.status <> 'dispatching' and coalesce(c.dispatched_at, c.created_at) >= ?`;
    return (await this.query(`select 1 from task_commands c where c.task_id = ? and ${sent}
      union all select 1 from tasks t join outbox_messages q on q.topic = ${LANE_TOPIC} and q.ordering_key = ${laneSql("t.agent_id", `coalesce(${contextSql("t.remote_context_id")}, t.remote_task_id)`)}
        join task_commands c on c.id = q.aggregate_id and c.task_id is null where t.id = ? and ${sent} limit 1`, [taskId, moment, taskId, moment])).length > 0;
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
