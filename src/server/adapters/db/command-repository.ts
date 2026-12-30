import type { EntityManager } from "@mikro-orm/core";
import type { TaskCommandRepository } from "../../application/ports/persistence";
import type { TaskCommandRecord } from "../../domain/persistence-model";
import { TaskCommandEntity } from "./entities";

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
  async update(organizationId: string, id: string, changes: Pick<TaskCommandRecord, "status" | "resultJson" | "lastError" | "updatedAt" | "errorKind" | "taskId">) {
    await this.entityManager.nativeUpdate(TaskCommandEntity, { organizationId, id }, changes);
  }
  private record(entity: TaskCommandEntity): TaskCommandRecord {
    return { skillId: entity.skillId ?? null, id: entity.id, organizationId: entity.organizationId, agentId: entity.agentId, tenant: entity.tenant,
      action: entity.action, idempotencyKey: entity.idempotencyKey, messageId: entity.messageId,
      payloadDigest: entity.payloadDigest, payloadObjectKey: entity.payloadObjectKey, status: entity.status,
      resultJson: entity.resultJson ?? null, lastError: entity.lastError ?? null, errorKind: entity.errorKind ?? null,
      actorUserId: entity.actorUserId ?? null, taskId: entity.taskId ?? null, createdAt: entity.createdAt, updatedAt: entity.updatedAt };
  }
}
