import type { InboxItem, NotificationEvent, NotificationRecord } from "../../domain/notification-model";
import type { OutboxMessageRecord, TaskRecord } from "../../domain/persistence-model";
import type { TaskAssignmentRecord } from "../../domain/workflow-model";
import type { ApprovalGate } from "./approval-gate";
import type { ChannelPorts } from "./channels";
import type { DecisionRepository } from "./decisions";
import type { OutboxRepository } from "./persistence";

export const NOTIFICATION_TOPIC = "notification.event";
export const WEBHOOK_TOPIC = "notification.webhook";

export interface InboxQuery { unreadOnly: boolean; limit: number; before?: { createdAt: Date; id: string } }

export interface NotificationRepository {
  /** Idempotent on the notification ID: returns false, writing nothing, when it already exists. `read`: it only keeps a record, so it arrives as read. */
  insert(notification: NotificationRecord, membershipIds: readonly string[], now: Date, read?: boolean): Promise<boolean>;
  find(organizationId: string, id: string): Promise<NotificationRecord | undefined>;
  recipientNames(organizationId: string, id: string): Promise<string[]>;
  inbox(organizationId: string, membershipId: string, query: InboxQuery): Promise<InboxItem[]>;
  /** Marks only the caller's own rows; unknown or foreign IDs change nothing. */
  markRead(organizationId: string, membershipId: string, ids: string[], now: Date): Promise<number>;
  markAllRead(organizationId: string, membershipId: string, now: Date): Promise<number>;
}

export interface FanoutPorts {
  notifications: NotificationRepository;
  outbox: ChannelPorts["outbox"];
  /** Slack, Teams and email. Undefined where the operator allows none of them: then nothing about them is read or written. */
  channels?: ChannelPorts["channels"];
  requests: Pick<DecisionRepository, "findRequest" | "listRequests" | "currentAuthors">;
  gate: Pick<ApprovalGate, "contributors">;
  tasks: { findById(organizationId: string, id: string): Promise<TaskRecord | undefined> };
  assignments: { findAssignment(organizationId: string, taskId: string): Promise<TaskAssignmentRecord | undefined> };
  agentName(organizationId: string, agentId: string): Promise<string>;
  membershipOfUser(organizationId: string, userId: string): Promise<string | undefined>;
  /** The enabled members who hold the permission now, ordered by ID; with `only`, just those of them. */
  eligibleMembers(organizationId: string, target: { agentId: string; skillId: string | null }, permission: "read" | "operate", only?: readonly string[]): Promise<Array<{ membershipId: string; userId: string; role: string }>>;
  /** The members of the team that hears of an agent's approvals first. Null when it has none. */
  approvalTeam(organizationId: string, agentId: string): Promise<readonly string[] | null>;
  /** The administrators who can sign in, ordered by ID. */
  administrators(organizationId: string): Promise<string[]>;
  displayName(organizationId: string, membershipId: string): Promise<string>;
  /** Whether this organization's notifications go to a webhook as well, by the settings of now. */
  hasWebhook(organizationId: string): Promise<boolean>;
  freshen(organizationId: string, notificationId: string): Promise<void>;
}

export interface FanoutUnitOfWork {
  /** One transaction; claim and finish are fenced by the lease owner. */
  run<T>(work: (ports: FanoutPorts) => Promise<T>): Promise<T>;
}

/** An external channel. Delivery is at least once; receivers deduplicate on the notification ID. */
export interface NotificationChannel {
  readonly name: string;
  send(delivery: { notification: NotificationRecord; organizationSlug: string; recipients: string[]; signal: AbortSignal }): Promise<void>;
}

/** The queue as the delivery worker uses it. */
export interface DeliveryQueue extends OutboxRepository {
  /** Hands back a message whose delivery was cut short through no fault of the receiver: it keeps its place, and the attempt does not count. */
  release(id: string, organizationId: string, owner: string, now: Date): Promise<boolean>;
}
export interface DeliveryPorts {
  notifications: NotificationRepository;
  outbox: DeliveryQueue;
  /** Where this organization's notifications go, by the settings of now. Undefined when that was turned off since the message was queued. */
  webhook(organizationId: string): Promise<NotificationChannel | undefined>;
  organizationSlug(organizationId: string): Promise<string | undefined>;
}
export interface DeliveryUnitOfWork { run<T>(work: (ports: DeliveryPorts) => Promise<T>): Promise<T>; }

export type EventMessage = OutboxMessageRecord & { payloadJson: NotificationEvent };
