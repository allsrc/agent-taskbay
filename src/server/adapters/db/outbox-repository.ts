import { raw, type EntityManager } from "@mikro-orm/core";
import type { EntityManager as SqlEntityManager } from "@mikro-orm/sql";
import type { DeliveryQueue } from "../../application/ports/notifications";
import type { OutboxMessageRecord } from "../../domain/persistence-model";
import { OutboxMessageEntity } from "./entities";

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

export class MikroOrmOutboxRepository implements DeliveryQueue {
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

  async release(id: string, organizationId: string, owner: string, now: Date) {
    return (await this.entityManager.nativeUpdate(OutboxMessageEntity,
      { id, organizationId, status: "processing", leaseOwner: owner, leaseUntil: { $gt: now } },
      { status: "pending", attempts: raw("attempts - 1"), leaseOwner: null, leaseUntil: null })) === 1;
  }

  async enqueue(message: OutboxMessageRecord) {
    const entity = this.entityManager.create(OutboxMessageEntity, message);
    this.entityManager.persist(entity);
    await this.entityManager.flush();
    return outboxMessageRecord(entity);
  }

  /** For a message whose ID says what it is about, so a repeat of the same request adds nothing. */
  async enqueueOnce({ payloadJson, ...message }: OutboxMessageRecord) {
    return (await (this.entityManager as SqlEntityManager).execute(`insert into outbox_messages
        (id, organization_id, topic, aggregate_type, aggregate_id, ordering_key, payload_json, available_at, attempts, status, created_at)
      values (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?) on conflict (id) do nothing returning id`, [message.id, message.organizationId, message.topic, message.aggregateType, message.aggregateId,
      message.orderingKey ?? null, JSON.stringify(payloadJson), message.availableAt, message.attempts, message.status, message.createdAt])).length > 0;
  }

  async findById(organizationId: string, id: string) {
    const entity = await this.entityManager.findOne(OutboxMessageEntity, {
      id,
      organizationId,
    });
    return entity ? outboxMessageRecord(entity) : undefined;
  }
}
