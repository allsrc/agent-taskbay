import type { MikroORM } from "@mikro-orm/core";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmNotificationRepository } from "../adapters/db/notification-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmWorkflowRepository } from "../adapters/db/workflow-repository";
import { MikroOrmOutboxRepository } from "../adapters/db/outbox-repository";
import { OrganizationEntity } from "../adapters/db/entities";
import { loadNotifyConfig, WebhookChannel } from "../adapters/notify/webhook-channel";
import { systemActor } from "../application/ports/actor";
import type { DeliveryUnitOfWork, FanoutPorts, FanoutUnitOfWork } from "../application/ports/notifications";
import { NotificationDelivery, NotificationFanout } from "../application/services/notification-fanout";
import { accessFor } from "./access";
import { selfReviewAllowed } from "./approval-policy";
import { eligibleMembers } from "./reviewers";
import { sharedPorts } from "./shared-ports";

type Em = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];

// Read once per process. Without a channel, or with one that is set up wrongly, people are told in the app only; the reason goes to the log once.
let channel: WebhookChannel | null | undefined;
export function notificationChannel() {
  if (channel === undefined) {
    channel = null;
    try { const { webhook } = loadNotifyConfig(); if (webhook) channel = new WebhookChannel(webhook); }
    catch (error) { console.error(error instanceof Error ? error.message : "Notification channel is misconfigured."); }
  }
  return channel ?? undefined;
}
export function resetNotificationChannelForTests() { channel = undefined; }

async function fanoutPorts(em: Em): Promise<FanoutPorts> {
  const shared = sharedPorts(em, await accessFor(em, systemActor("notification-fanout")));
  return { notifications: new MikroOrmNotificationRepository(em), outbox: shared.outbox, requests: new MikroOrmDecisionRepository(em), tasks: shared.tasks,
    assignments: new MikroOrmWorkflowRepository(em), agentName: shared.agentName, membershipOfUser: shared.membershipOfUser,
    eligibleMembers: (organizationId, target, permission, only) => eligibleMembers(em, organizationId, target, permission, only), gate: new DatabaseApprovalGate(em),
    displayName: shared.displayName, freshen: shared.freshen,
    organizationSlug: async (organizationId) => (await em.findOne(OrganizationEntity, { id: organizationId }))?.slug };
}
export function createNotificationFanout(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const work: FanoutUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional(async (transaction) => callback(await fanoutPorts(transaction))), options.orm) };
  return new NotificationFanout(work, options.channel ?? notificationChannel(), undefined, selfReviewAllowed());
}
export function createNotificationDelivery(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const external = options.channel ?? notificationChannel();
  if (!external) return undefined;
  const work: DeliveryUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional((transaction) => callback({
    notifications: new MikroOrmNotificationRepository(transaction), outbox: new MikroOrmOutboxRepository(transaction),
    organizationSlug: async (organizationId) => (await transaction.findOne(OrganizationEntity, { id: organizationId }))?.slug })), options.orm) };
  return new NotificationDelivery(work, external);
}
