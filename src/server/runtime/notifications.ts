import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmNotificationRepository } from "../adapters/db/notification-repository";
import { OrganizationEntity, OutboxMessageEntity } from "../adapters/db/entities";
import { WEBHOOK_TOPIC } from "../application/ports/notifications";
import type { NotificationView } from "../../shared/notification-types";
import { notificationResolved, type InboxItem } from "../domain/notification-model";
import type { TaskRecord } from "../domain/persistence-model";
import type { PersonActor } from "../application/ports/actor";
import { authorize } from "../application/services/authorization";
import { enqueueNotificationEvent } from "../application/services/notification-fanout";
import { accessFor } from "./access";
import { notificationChannel } from "./notification-delivery";
import { sharedPorts } from "./shared-ports";

export const inboxQuerySchema = z.object({ unread: z.enum(["true", "false"]).default("false"), limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(300).optional() }).strict();
export const markReadSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(100).optional(), all: z.literal(true).optional() }).strict()
  .refine((value) => Boolean(value.ids) !== Boolean(value.all), "Provide either ids or all.");

/** Keyset position is the recipient row (time, recipient ID), which is what the inbox is ordered by. */
const encode = (item: Pick<InboxItem, "createdAt" | "recipientId">) => Buffer.from(JSON.stringify([item.createdAt.toISOString(), item.recipientId])).toString("base64url");
function decode(cursor: string): { createdAt: Date; id: string } | undefined {
  try { const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [string, string]; const createdAt = new Date(at);
    return typeof id === "string" && !Number.isNaN(createdAt.getTime()) ? { createdAt, id } : undefined; } catch { return undefined; }
}
export const inboxView = (item: InboxItem, resolved: boolean): NotificationView => ({ id: item.id, kind: item.kind, title: item.title, body: item.body, link: item.link, taskId: item.taskId,
  createdAt: item.createdAt.toISOString(), readAt: item.readAt?.toISOString() ?? null, resolved });

/**
 * The signed-in member's own notifications. Anything about a task the member can no longer read is hidden, so revoking
 * access also withdraws what the notification said.
 */
export async function listInbox(actor: PersonActor, query: { unreadOnly: boolean; limit: number; cursor?: string }, options: { orm?: MikroORM } = {}) {
  let before = query.cursor ? decode(query.cursor) : undefined;
  if (query.cursor && !before) throw Object.assign(new Error("Invalid cursor."), { status: 400 });
  return withJobEntityManager(async (em) => {
    const repository = new MikroOrmNotificationRepository(em);
    const { tasks } = sharedPorts(em, await accessFor(em, actor));
    const visibleTasks = new Map<string, TaskRecord | undefined>();
    const visible = async (item: InboxItem) => {
      if (!item.taskId) return true;
      if (!visibleTasks.has(item.taskId)) visibleTasks.set(item.taskId, await tasks.findById(actor.organizationId, item.taskId, false));
      return visibleTasks.get(item.taskId) !== undefined;
    };
    const items: InboxItem[] = []; let next: string | null = null;
    for (let round = 0; round < 5 && items.length < query.limit; round++) {
      const rows = await repository.inbox(actor.organizationId, actor.membershipId, { unreadOnly: query.unreadOnly, limit: query.limit + 1, before });
      for (const row of rows.slice(0, query.limit)) { if (items.length < query.limit && await visible(row)) items.push(row); }
      const examined = rows.slice(0, query.limit);
      if (rows.length > query.limit) { before = { createdAt: examined.at(-1)!.createdAt, id: examined.at(-1)!.recipientId }; next = encode(examined.at(-1)!); } else { next = null; break; }
      if (items.length >= query.limit) break;
    }
    const unreadRows = await repository.inbox(actor.organizationId, actor.membershipId, { unreadOnly: true, limit: 100 });
    let unread = 0; for (const row of unreadRows) if (await visible(row)) unread += 1;
    const open = await repository.openRequests(actor.organizationId, [...new Set(items.flatMap((item) => item.subjectId ?? []))], new Date());
    const handed = items.filter((item) => item.kind === "task.assigned" || item.kind === "task.escalated");
    const owned = await repository.ownedTasks(actor.organizationId, actor.membershipId, [...new Set(handed.flatMap((item) => item.taskId ?? []))]);
    const resolved = (item: InboxItem) => notificationResolved(item.kind, { requestOpen: item.subjectId !== null && open.has(item.subjectId),
      owned: item.taskId !== null && owned.has(item.taskId),
      taskState: (item.taskId && visibleTasks.get(item.taskId)?.state) || null });
    return { items: items.map((item) => inboxView(item, resolved(item))), next, unread };
  }, options.orm);
}

export async function markRead(actor: PersonActor, input: { ids?: string[]; all?: true }, options: { orm?: MikroORM } = {}) {
  return withJobEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    const repository = new MikroOrmNotificationRepository(transaction);
    const now = new Date();
    const updated = input.all ? await repository.markAllRead(actor.organizationId, actor.membershipId, now) : await repository.markRead(actor.organizationId, actor.membershipId, input.ids ?? [], now);
    // Other tabs and devices of this person re-query on the shared signal; their membership ID is a stable aggregate.
    if (updated > 0) await sharedPorts(transaction, access).freshen(actor.organizationId, actor.membershipId);
    return updated;
  }), options.orm);
}

/** Administrator view of the external channel: whether it is on, where it goes (host only) and how deliveries are faring. */
export async function channelStatus(actor: PersonActor, options: { orm?: MikroORM } = {}) {
  const external = notificationChannel();
  return withJobEntityManager(async (em) => {
    authorize((await accessFor(em, actor)).actor, "administer");
    const rows = await em.getConnection().execute(
      "select status, count(*)::int as count from outbox_messages where organization_id = ? and topic = ? group by status", [actor.organizationId, WEBHOOK_TOPIC]) as Array<{ status: string; count: number }>;
    const counts = Object.fromEntries(rows.map((row) => [row.status, row.count]));
    const failed = await em.findOne(OutboxMessageEntity, { organizationId: actor.organizationId, topic: WEBHOOK_TOPIC, status: "failed" }, { orderBy: { createdAt: "desc" } });
    const slug = (await em.findOne(OrganizationEntity, { id: actor.organizationId }))?.slug;
    return { configured: Boolean(external), enabledForOrganization: Boolean(external && slug && external.enabledFor(actor.organizationId, slug)), host: external?.host ?? null,
      counts: { pending: counts.pending ?? 0, processing: counts.processing ?? 0, delivered: counts.processed ?? 0, failed: counts.failed ?? 0 },
      lastFailure: failed ? { at: failed.createdAt.toISOString(), message: failed.lastError } : null };
  }, options.orm);
}

/** Queues a notification to the administrator through the real pipeline, including the external channel. */
export async function sendTestNotification(actor: PersonActor, options: { orm?: MikroORM } = {}) {
  await withJobEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    authorize(access.actor, "administer");
    await new DatabaseAuditLog(transaction).append(actor.organizationId, access.actor, { action: "notification.test_sent", targetId: actor.membershipId });
    await enqueueNotificationEvent(sharedPorts(transaction, access).outbox, actor.organizationId, { kind: "test", actorUserId: actor.userId, toMembershipId: actor.membershipId }, new Date());
  }), options.orm);
}
