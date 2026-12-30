import type { MikroORM } from "@mikro-orm/core";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmNotificationRepository } from "../adapters/db/notification-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmWorkflowRepository } from "../adapters/db/workflow-repository";
import { OrganizationEntity } from "../adapters/db/entities";
import { loadNotifyConfig, WebhookChannel } from "../adapters/notify/webhook-channel";
import type { DeliveryUnitOfWork, FanoutPorts, FanoutUnitOfWork } from "../application/ports/notifications";
import { NotificationDelivery, NotificationFanout } from "../application/services/notification-fanout";
import { sharedPorts } from "./shared-ports";

type Em = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];

// Read once per process; a bad value fails loudly where the workers start, and an absent one means in-app only.
let channel: WebhookChannel | null | undefined;
export function notificationChannel() {
  if (channel === undefined) { const config = loadNotifyConfig(); channel = config.webhook ? new WebhookChannel(config.webhook) : null; }
  return channel ?? undefined;
}
export function resetNotificationChannelForTests() { channel = undefined; }

function fanoutPorts(em: Em): FanoutPorts {
  const shared = sharedPorts(em);
  return { notifications: new MikroOrmNotificationRepository(em), outbox: shared.outbox, requests: new MikroOrmDecisionRepository(em), tasks: shared.tasks,
    assignments: new MikroOrmWorkflowRepository(em), agentName: shared.agentName, membershipOfUser: shared.membershipOfUser, reviewers: shared.reviewers,
    membershipCan: shared.membershipCan, displayName: shared.displayName, freshen: shared.freshen,
    organizationSlug: async (organizationId) => (await em.findOne(OrganizationEntity, { id: organizationId }))?.slug };
}
export function createNotificationFanout(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const work: FanoutUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional((transaction) => callback(fanoutPorts(transaction))), options.orm) };
  return new NotificationFanout(work, options.channel ?? notificationChannel());
}
export function createNotificationDelivery(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const external = options.channel ?? notificationChannel();
  if (!external) return undefined;
  const work: DeliveryUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional((transaction) => callback({
    notifications: new MikroOrmNotificationRepository(transaction), outbox: sharedPorts(transaction).outbox,
    organizationSlug: async (organizationId) => (await transaction.findOne(OrganizationEntity, { id: organizationId }))?.slug })), options.orm) };
  return new NotificationDelivery(work, external);
}
