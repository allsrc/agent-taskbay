import type { MikroORM } from "@mikro-orm/core";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmNotificationRepository } from "../adapters/db/notification-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmWorkflowRepository } from "../adapters/db/workflow-repository";
import { MikroOrmOutboxRepository } from "../adapters/db/outbox-repository";
import { DatabaseChannelRepository } from "../adapters/db/channel-repository";
import { MembershipEntity, OrganizationEntity, UserEntity } from "../adapters/db/entities";
import { loadNotifyConfig, WebhookChannel } from "../adapters/notify/webhook-channel";
import { systemActor } from "../application/ports/actor";
import type { Clock } from "../application/ports/clock";
import type { DeliveryUnitOfWork, FanoutPorts, FanoutUnitOfWork } from "../application/ports/notifications";
import { NotificationDelivery, NotificationFanout } from "../application/services/notification-fanout";
import type { ChannelsAllowed } from "../domain/channel-model";
import { accessFor } from "./access";
import { selfReviewAllowed } from "./approval-policy";
import { channelsAllowed, personalKinds } from "./channels/config";
import { approvalTeam, eligibleMembers } from "./reviewers";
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

async function fanoutPorts(em: Em, outside: boolean): Promise<FanoutPorts> {
  const shared = sharedPorts(em, await accessFor(em, systemActor("notification-fanout")));
  return { notifications: new MikroOrmNotificationRepository(em), outbox: new MikroOrmOutboxRepository(em), ...(outside ? { channels: new DatabaseChannelRepository(em) } : {}), requests: new MikroOrmDecisionRepository(em), tasks: shared.tasks,
    assignments: new MikroOrmWorkflowRepository(em), agentName: shared.agentName, membershipOfUser: shared.membershipOfUser,
    eligibleMembers: (organizationId, target, permission, only) => eligibleMembers(em, organizationId, target, permission, only), gate: new DatabaseApprovalGate(em),
    approvalTeam: (organizationId, agentId) => approvalTeam(em, organizationId, agentId),
    administrators: async (organizationId) => {
      const members = await em.find(MembershipEntity, { organizationId, role: "admin", enabled: true }, { refresh: true, orderBy: { id: "asc" } });
      const users = new Set((members.length ? await em.find(UserEntity, { id: { $in: members.map((member) => member.userId) }, enabled: true }, { refresh: true }) : []).map((user) => user.id));
      return members.filter((member) => users.has(member.userId)).map((member) => member.id);
    },
    displayName: shared.displayName, freshen: shared.freshen,
    organizationSlug: async (organizationId) => (await em.findOne(OrganizationEntity, { id: organizationId }))?.slug };
}
export function createNotificationFanout(options: { orm?: MikroORM; channel?: WebhookChannel; allowed?: ChannelsAllowed; clock?: Clock } = {}) {
  const outside = personalKinds(options.allowed ?? channelsAllowed()).length > 0;
  const work: FanoutUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional(async (transaction) => callback(await fanoutPorts(transaction, outside))), options.orm) };
  return new NotificationFanout(work, options.channel ?? notificationChannel(), options.clock, selfReviewAllowed());
}
export function createNotificationDelivery(options: { orm?: MikroORM; channel?: WebhookChannel } = {}) {
  const external = options.channel ?? notificationChannel();
  if (!external) return undefined;
  const work: DeliveryUnitOfWork = { run: (callback) => withJobEntityManager((em) => em.transactional((transaction) => callback({
    notifications: new MikroOrmNotificationRepository(transaction), outbox: new MikroOrmOutboxRepository(transaction),
    organizationSlug: async (organizationId) => (await transaction.findOne(OrganizationEntity, { id: organizationId }))?.slug })), options.orm) };
  return new NotificationDelivery(work, external);
}
