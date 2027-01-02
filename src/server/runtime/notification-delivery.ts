import type { MikroORM } from "@mikro-orm/core";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmNotificationRepository } from "../adapters/db/notification-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmWorkflowRepository } from "../adapters/db/workflow-repository";
import { MikroOrmOutboxRepository } from "../adapters/db/outbox-repository";
import { OrganizationEntity } from "../adapters/db/entities";
import type { WebhookChannel } from "../adapters/notify/webhook-channel";
import { systemActor } from "../application/ports/actor";
import type { DeliveryUnitOfWork, FanoutPorts, FanoutUnitOfWork } from "../application/ports/notifications";
import { NotificationDelivery, NotificationFanout } from "../application/services/notification-fanout";
import { accessFor } from "./access";
import { selfReviewAllowed } from "./approval-policy";
import { hasWebhook, operatorWebhook, webhookOf, webhookWatch } from "./channels/webhook";
import { eligibleMembers } from "./reviewers";
import { sharedPorts } from "./shared-ports";

export { resetNotificationChannelForTests } from "./channels/webhook";

type Em = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];

/** `channel` stands in for the webhook in tests. */
async function fanoutPorts(em: Em, channel?: WebhookChannel): Promise<FanoutPorts> {
  const shared = sharedPorts(em, await accessFor(em, systemActor("notification-fanout")));
  return { notifications: new MikroOrmNotificationRepository(em), outbox: shared.outbox, requests: new MikroOrmDecisionRepository(em), tasks: shared.tasks,
    assignments: new MikroOrmWorkflowRepository(em), agentName: shared.agentName, membershipOfUser: shared.membershipOfUser,
    eligibleMembers: (organizationId, target, permission, only) => eligibleMembers(em, organizationId, target, permission, only), gate: new DatabaseApprovalGate(em),
    displayName: shared.displayName, freshen: shared.freshen, hasWebhook: (organizationId) => hasWebhook(em, organizationId, channel) };
}
export function createNotificationFanout(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const work: FanoutUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional(async (transaction) => callback(await fanoutPorts(transaction, options.channel))), options.orm) };
  return new NotificationFanout(work, undefined, selfReviewAllowed());
}
/** Undefined when nobody can set up a webhook here. While an administrator may, the queue is only looked at once there is one. */
export function createNotificationDelivery(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const given = options.channel ?? operatorWebhook(), watch = given ? undefined : webhookWatch(options.orm);
  if (given === "unusable" || (!given && !watch)) return undefined;
  const work: DeliveryUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional((transaction) => callback({
    notifications: new MikroOrmNotificationRepository(transaction), outbox: new MikroOrmOutboxRepository(transaction),
    webhook: (organizationId) => webhookOf(transaction, organizationId, options.channel),
    organizationSlug: async (organizationId) => (await transaction.findOne(OrganizationEntity, { id: organizationId }))?.slug })), options.orm) };
  const delivery = new NotificationDelivery(work);
  return { runOne: async (signal?: AbortSignal) => (!watch || await watch()) && await delivery.runOne(signal) };
}
