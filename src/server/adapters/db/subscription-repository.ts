import { randomUUID } from "node:crypto";
import { LockMode, type EntityManager } from "@mikro-orm/core";
import type { SubscriptionRepository } from "../../application/ports/persistence";
import type { SubscriptionRecord, TaskRecord } from "../../domain/persistence-model";
import { observationPaused } from "../../domain/task-state";
import { SubscriptionEntity } from "./entities";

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
