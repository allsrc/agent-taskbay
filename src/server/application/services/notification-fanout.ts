import { randomUUID } from "node:crypto";
import { audienceFor } from "../../domain/audience";
import { MAX_OUTSIDE, type ChannelKind } from "../../domain/channel-model";
import type { NotificationEvent, NotificationKind, NotificationRecord } from "../../domain/notification-model";
import type { TaskRecord } from "../../domain/persistence-model";
import { stuckText } from "../../../shared/bar-text";
import { cut } from "../../../shared/storable";
import { untitledTask } from "../../../shared/task-view";
import type { OutboxRepository } from "../ports/persistence";
import { NOTIFICATION_TOPIC, WEBHOOK_TOPIC, type DeliveryUnitOfWork, type FanoutPorts, type FanoutUnitOfWork, type NotificationChannel } from "../ports/notifications";
import type { Clock } from "../ports/clock";
import { barFor, loadInvolvement } from "./approval-gate";
import { planDeliveries } from "./channels/plan-deliveries";
import { unansweredId } from "./event-identity";

export const MAX_FANOUT_ATTEMPTS = 5;
export const MAX_DELIVERY_ATTEMPTS = 8;
export const MAX_NEEDS_INPUT_RECIPIENTS = 25;
const OPEN = ["pending", "changes_requested"];
/** These stay between Taskbay and its people. Receivers of the webhook know a closed list of the others. */
const NOT_FOR_WEBHOOK: ReadonlySet<NotificationKind> = new Set(["approval.unanswered", "approval.not_received", "approval.recorded", "channel.linked", "channel.unreachable", "channel.broken"]);
/** After these a card shows something else. The other approval events change nothing on one that is out. */
const CHANGES_CARDS: ReadonlySet<NotificationKind> = new Set(["approval.revised", "approval.assigned", "approval.decided", "approval.expired", "approval.superseded", "approval.not_sent", "approval.not_received"]);
const CHANNEL: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email", webhook: "The webhook" };

/** Called in the transaction that causes the event; people and wording are resolved later from current state. */
export function enqueueNotificationEvent(outbox: OutboxRepository, organizationId: string, event: NotificationEvent, now: Date) {
  return outbox.enqueue({ id: randomUUID(), organizationId, topic: NOTIFICATION_TOPIC, aggregateType: "notification", aggregateId: event.subjectId ?? event.taskId ?? organizationId,
    payloadJson: event as never, status: "pending", availableAt: now, attempts: 0, leaseOwner: null, leaseUntil: null, lastError: null, createdAt: now, processedAt: null });
}

const quote = (text: string) => `“${text}”`;
/** The stored title is what a person first asked for. Without one the task is named by its ID, never after the agent. */
const taskLabel = (task: TaskRecord) => cut(task.title?.trim() ?? "", 120) || untitledTask(task.remoteTaskId ?? task.id);

interface Resolved { title: string; body: string; link: string; recipients: readonly string[];
  /** Those of them who also get a message outside Taskbay. Left out: all of them, or nobody if that is too many. */
  outside?: readonly string[];
  /** The version they are asked to decide. */
  asks?: { requestId: string; revision: number; agentId: string; expiresAt: Date };
  /** When everyone else who may review is told, if nobody has decided. */
  widenAt?: Date | null;
  /** It keeps a record, and asks for no attention. */
  read?: true }

/**
 * Decides who is told, and what they read, from the event and the current state. Wording never includes the content
 * of proposals, rationales or notes: only titles the console already shows to anyone who can open the task.
 */
async function resolve(ports: FanoutPorts, organizationId: string, event: NotificationEvent, now: Date, selfReview: boolean): Promise<Resolved | undefined> {
  // An administrator's own check that the pipeline and channel work end to end; it names no task or approval.
  if (event.kind === "test") return { title: "Test notification", body: "If you can read this, notifications are working.", link: "/notifications", recipients: event.toMembershipId ? [event.toMembershipId] : [] };
  if (event.kind.startsWith("channel.")) return aboutChannel(ports, organizationId, event);
  const task = event.taskId ? await ports.tasks.findById(organizationId, event.taskId) : undefined;
  const request = event.subjectId && event.kind.startsWith("approval.") ? await ports.requests.findRequest(organizationId, event.subjectId) : undefined;
  if (event.kind.startsWith("approval.") && (!request || !task)) return undefined;
  const subject = request ?? task;
  const agentName = subject ? await ports.agentName(organizationId, subject.agentId) : "Agent";
  const actorMembership = event.actorUserId ? await ports.membershipOfUser(organizationId, event.actorUserId) : undefined;

  const filterReadable = async (membershipIds: Array<string | null | undefined>, target: { agentId: string; skillId: string | null }) =>
    (await ports.eligibleMembers(organizationId, target, "read", membershipIds.filter((id): id is string => Boolean(id) && id !== actorMembership))).map((member) => member.membershipId);

  if (request) {
    const link = `/approvals/${request.id}`;
    const requester = request.requesterUserId ? await ports.membershipOfUser(organizationId, request.requesterUserId) : undefined;
    const target = { agentId: request.agentId, skillId: request.skillId };
    const open = OPEN.includes(request.status), decidable = request.status === "pending" && request.expiresAt > now;
    const asks = { requestId: request.id, revision: request.currentRevision, agentId: request.agentId, expiresAt: request.expiresAt };
    const what = `${quote(request.title)} from ${agentName}`, whatAndRisk = `${what}${request.risk === "high" ? " (high risk)" : ""}`;
    /** Tells the people who may decide, the agent's team first. When nobody may, tells the administrators, who can change that. */
    const reviewers = async (kind: "approval.requested" | "approval.revised" | "approval.unanswered" | "approval.expiring", title: string, body: string, then = ""): Promise<Resolved> => {
      const operators = await ports.eligibleMembers(organizationId, target, "operate");
      const involved = await loadInvolvement(ports, organizationId, [request]);
      const may = operators.filter((member) => !barFor(request, involved.part(request, member.userId), selfReview)).map((member) => member.membershipId), assigned = request.assignedMembershipId;
      const { why, people, outside, widenAt } = audienceFor({ event: kind, may, causedBy: actorMembership ?? null, assigned, team: assigned ? null : await ports.approvalTeam(organizationId, request.agentId),
        administrators: operators.filter((member) => member.role === "admin").map((member) => member.membershipId), expiresAt: request.expiresAt, now });
      const told = { link, recipients: people, outside: decidable ? outside : [], asks, widenAt: decidable ? widenAt : null };
      if (why !== "nobody") return { ...told, title, body: `${body}${then}` };
      // Somebody could decide it without the assignment. Then another reviewer would not help.
      return { ...told, title: "Approval needs another reviewer", body: `${body}. ${assigned && may.length ? stuckText({ assignedTo: await ports.displayName(organizationId, assigned), mayReject: true }) : "No one else can review this. Add a reviewer, reject it, or cancel the task."}` };
    };
    switch (event.kind) {
      case "approval.requested":
      case "approval.revised":
        return open ? reviewers(event.kind, event.kind === "approval.requested" ? "Approval needed" : "Revised proposal to review", whatAndRisk) : undefined;
      case "approval.unanswered":
        // About one version, and only while it is open to everyone.
        return decidable && !request.assignedMembershipId && event.detail === String(request.currentRevision) ? reviewers(event.kind, "Approval needed", whatAndRisk, ". The team that is told first has not decided it yet.") : undefined;
      case "approval.assigned":
        return { title: "Approval assigned to you", link, body: what, recipients: await filterReadable([event.toMembershipId], target), ...(decidable ? { asks } : { outside: [] }) };
      case "approval.decided": {
        const words: Record<string, string> = { approve: "approved", edit: "edited and approved", reject: "rejected", request_changes: "sent back for changes" };
        const verb = words[event.detail ?? ""] ?? "decided";
        const reviewer = actorMembership ? await ports.displayName(organizationId, actorMembership) : "A reviewer";
        return { title: `Your request was ${verb}`, link, body: `${reviewer} ${verb} ${quote(request.title)}`, recipients: await filterReadable([requester], target) };
      }
      case "approval.expiring":
        return open ? reviewers(event.kind, "Approval expiring soon", `${quote(request.title)} expires within 15 minutes`) : undefined;
      case "approval.expired":
        return { title: "Approval expired", link, body: `${quote(request.title)} expired without a decision`, recipients: await filterReadable([requester, request.assignedMembershipId], target) };
      case "approval.superseded":
        return { title: "Approval superseded", link, body: `${quote(request.title)} can no longer authorize anything`, recipients: await filterReadable([requester, request.assignedMembershipId], target) };
      case "approval.not_sent": {
        const now = (await ports.requests.listRequests(organizationId, { status: "pending", taskId: request.taskId }, 1))[0];
        return { title: "Approved text was not sent", link: now ? `/approvals/${now.id}` : link, body: `${quote(request.title)}: ${event.detail === "approval_unknown" ? `${agentName}'s answer to your last message was lost` : `${agentName} asked for something else first`}`, recipients: await filterReadable([event.toMembershipId], target) };
      }
      case "approval.not_received":
        return { title: "Approved text may not have arrived", link, body: `${quote(request.title)}: ${agentName} may not have received it. Look at the task before you send anything again.`, recipients: await filterReadable([event.toMembershipId], target) };
      case "approval.recorded": {
        const [chat, outcome] = (event.detail ?? "").split(":");
        // For the person whose account was used, who would notice if it was somebody else. The inbox hides it from whoever may not read the task.
        return { title: `${outcome === "reject" ? "Rejected" : "Approved"} in your name in ${CHANNEL[chat as ChannelKind] ?? "a chat"}`, link, body: what, recipients: event.toMembershipId ? [event.toMembershipId] : [], read: true };
      }
      default: return undefined;
    }
  }

  if (!task) return undefined;
  const link = `/tasks/${task.id}`;
  const target = { agentId: task.agentId, skillId: task.skillId ?? null };
  const label = taskLabel(task);
  const assignment = await ports.assignments.findAssignment(organizationId, task.id);
  switch (event.kind) {
    case "task.assigned":
      return { title: "Task assigned to you", link, body: `${quote(label)} from ${agentName}`, recipients: await filterReadable([event.toMembershipId], target) };
    case "task.escalated": {
      const to = event.toMembershipId ? await ports.displayName(organizationId, event.toMembershipId) : undefined;
      const from = event.fromMembershipId ? await ports.displayName(organizationId, event.fromMembershipId) : "the previous owner";
      return { title: "Overdue task escalated", link, recipients: await filterReadable([event.toMembershipId, event.fromMembershipId], target),
        body: to ? `${quote(label)} moved from ${from} to ${to}` : `${quote(label)} is overdue; ${from} keeps it` };
    }
    case "task.needs_input": {
      // The task's question is with whoever decides the approval, and that has its own notice. Being told twice about one question teaches people
      // to skip both. An approval that was sent back for changes or ran out holds nothing, so then people hear about the question.
      if ((await ports.requests.listRequests(organizationId, { status: "pending", taskId: task.id }, 20)).some((open) => open.expiresAt > now)) return undefined;
      const owner = assignment?.assigneeMembershipId;
      const { people, outside } = owner ? { people: await filterReadable([owner], target) } : audienceFor({ event: event.kind, may: (await ports.eligibleMembers(organizationId, target, "operate")).map((member) => member.membershipId),
        causedBy: actorMembership ?? null, assigned: null, team: await ports.approvalTeam(organizationId, task.agentId), administrators: [], expiresAt: null, now });
      const elsewhere = task?.origin === "discovered" ? "A task started outside Taskbay needs" : undefined;
      return { title: event.detail === "auth" ? (elsewhere ? `${elsewhere} authorization` : "Authorization needed") : (elsewhere ? `${elsewhere} input` : "Input needed"), link, body: `${agentName}: ${quote(label)}`,
        recipients: people.slice(0, MAX_NEEDS_INPUT_RECIPIENTS), ...(outside ? { outside } : {}) };
    }
    case "task.finished":
    case "task.failed": {
      const owner = assignment?.assigneeMembershipId;
      return { title: event.kind === "task.finished" ? "Task finished" : "Task failed", link, body: `${agentName}: ${quote(label)}`, recipients: owner ? await filterReadable([owner], target) : [] };
    }
    default: return undefined;
  }
}

/** What people hear about a channel itself. The names are ours, and the page behind the link says what is wrong. */
async function aboutChannel(ports: FanoutPorts, organizationId: string, event: NotificationEvent): Promise<Resolved | undefined> {
  const channel = event.subjectId ? await ports.channels?.findById(event.subjectId) : undefined;
  if (channel?.organizationId !== organizationId) return undefined;
  const mail = channel.kind === "email", name = CHANNEL[channel.kind], recipients = event.toMembershipId ? [event.toMembershipId] : [];
  switch (event.kind) {
    case "channel.linked":
      return { title: mail ? "Your email address is linked" : `Your ${name} account is linked`, link: "/settings", body: "It gets your notifications from now on. If you did not do this, remove the link in Settings.", recipients };
    case "channel.unreachable":
      return { title: mail ? "Email could not be delivered to you" : `${name} could not deliver to you`, link: "/settings", body: "Taskbay still shows everything that needs you. Settings says what is wrong.", recipients };
    case "channel.broken":
      return { title: event.detail === "no_answer" ? `${mail ? "The mail server" : name} does not answer` : `${name} stopped working`, link: `/admin/channels/${channel.kind}`, body: "Its messages wait until it works again. The page of the channel says what is wrong.",
        recipients: await ports.administrators(organizationId) };
    default: return undefined;
  }
}

/** The approvals whose cards may show something else after this event. */
async function changedBy(ports: FanoutPorts, organizationId: string, { kind, subjectId, taskId }: NotificationEvent): Promise<string[]> {
  if (subjectId && CHANGES_CARDS.has(kind)) return [subjectId];
  // The agent asks something, and a card shows its question beside the text of a person.
  return kind === "task.needs_input" && taskId ? (await ports.requests.listRequests(organizationId, { status: "pending", taskId }, 20)).map((request) => request.id) : [];
}

/** Turns queued events into inbox rows, messages on people's own channels and, when configured, one external delivery, exactly once each. */
export class NotificationFanout {
  constructor(private readonly work: FanoutUnitOfWork, private readonly channel?: NotificationChannel, private readonly clock: Clock = { now: () => new Date() },
    private readonly selfReview = false) {}

  async runOne() {
    const owner = randomUUID();
    const now = this.clock.now();
    const claimed = await this.work.run((ports) => ports.outbox.claim(NOTIFICATION_TOPIC, owner, now, new Date(now.getTime() + 30_000)));
    if (!claimed) return false;
    const { message } = claimed;
    const event = message.payloadJson as unknown as NotificationEvent;
    try {
      await this.work.run(async (ports) => {
        const { organizationId } = message, resolved = await resolve(ports, organizationId, event, this.clock.now(), this.selfReview);
        const finishedAt = this.clock.now(), queued = { organizationId, aggregateType: "notification", status: "pending", attempts: 0, leaseOwner: null, leaseUntil: null, lastError: null, createdAt: finishedAt, processedAt: null } as const;
        /** A test of one link is nobody else's business. */
        const oneLink = event.kind === "test" ? event.detail ?? null : null;
        let notification: NotificationRecord | null = null;
        if (resolved && resolved.recipients.length > 0) {
          notification = { id: message.id, organizationId, kind: event.kind as NotificationKind, taskId: event.taskId ?? null,
            subjectId: event.subjectId ?? null, actorUserId: event.actorUserId ?? null, title: cut(resolved.title, 200), body: resolved.body, link: resolved.link, createdAt: finishedAt };
          const created = await ports.notifications.insert(notification, resolved.recipients, finishedAt, resolved.read);
          if (created) {
            await ports.freshen(organizationId, message.id);
            const webhook = NOT_FOR_WEBHOOK.has(event.kind) || oneLink ? undefined : this.channel, slug = webhook ? await ports.organizationSlug(organizationId) : undefined;
            if (webhook && slug && webhook.enabledFor(organizationId, slug))
              await ports.outbox.enqueue({ ...queued, id: randomUUID(), topic: WEBHOOK_TOPIC, aggregateId: message.id, payloadJson: { notificationId: message.id }, availableAt: finishedAt });
          }
        }
        if (resolved?.asks && resolved.widenAt) {
          const { requestId, revision } = resolved.asks, later: NotificationEvent = { kind: "approval.unanswered", taskId: event.taskId, subjectId: requestId, detail: String(revision) };
          await ports.outbox.enqueueOnce({ ...queued, id: unansweredId(requestId, revision), topic: NOTIFICATION_TOPIC, aggregateId: requestId, payloadJson: later as never, availableAt: resolved.widenAt });
        }
        // Also when nobody is told in Taskbay: a decision of the only reviewer still changes every card. Last, because nothing is sent while these rows are locked.
        // If this is what failed every time, people are at least told in Taskbay.
        const inside = ports.channels && message.attempts >= MAX_FANOUT_ATTEMPTS;
        if (ports.channels && !inside) {
          const { recipients = [], outside = recipients.length > MAX_OUTSIDE ? [] : recipients, asks } = resolved ?? {};
          await planDeliveries({ channels: ports.channels }, { organizationId, notification, outside, accountId: oneLink, changed: await changedBy(ports, organizationId, event),
            event: { kind: event.kind, requestId: asks?.requestId ?? null, revision: asks?.revision ?? null, agentId: asks?.agentId ?? null, expiresAt: asks?.expiresAt ?? null } }, finishedAt);
        }
        if (!await ports.outbox.finish(message.id, message.organizationId, owner, finishedAt, { status: "processed", availableAt: finishedAt, processedAt: finishedAt, lastError: inside ? "People were told in Taskbay only: their other messages could not be prepared." : null }))
          throw new Error("Lease lost before completion.");
      });
    } catch {
      const failed = this.clock.now();
      const exhausted = message.attempts >= MAX_FANOUT_ATTEMPTS;
      await this.work.run((ports) => ports.outbox.finish(message.id, message.organizationId, owner, failed, exhausted
        ? { status: "failed", availableAt: failed, processedAt: null, lastError: "Notification could not be created after several attempts." }
        : { status: "pending", availableAt: new Date(failed.getTime() + Math.min(60_000, 1000 * 2 ** message.attempts)), processedAt: null, lastError: "Notification fan-out failed; retry scheduled." }));
    }
    return true;
  }
}

/** Sends each notification through the external channel with bounded retries; a failure never affects the inbox. */
export class NotificationDelivery {
  constructor(private readonly work: DeliveryUnitOfWork, private readonly channel: NotificationChannel, private readonly clock: Clock = { now: () => new Date() }) {}

  async runOne(signal: AbortSignal = new AbortController().signal) {
    const owner = randomUUID();
    const now = this.clock.now();
    const claimed = await this.work.run((ports) => ports.outbox.claim(WEBHOOK_TOPIC, owner, now, new Date(now.getTime() + 30_000)));
    if (!claimed) return false;
    const { message } = claimed;
    const outcome = await this.send(message.organizationId, (message.payloadJson as { notificationId: string }).notificationId, signal).then(() => undefined, (error: unknown) => error);
    const at = this.clock.now();
    // Stopping the process says nothing about the receiver, so the message goes back as it was.
    if (outcome !== undefined && signal.aborted) {
      await this.work.run((ports) => ports.outbox.release(message.id, message.organizationId, owner, at));
      return true;
    }
    await this.work.run((ports) => ports.outbox.finish(message.id, message.organizationId, owner, at, outcome === undefined
      ? { status: "processed", availableAt: at, processedAt: at, lastError: null }
      : message.attempts >= MAX_DELIVERY_ATTEMPTS
        ? { status: "failed", availableAt: at, processedAt: null, lastError: "Delivery failed after repeated attempts." }
        : { status: "pending", availableAt: new Date(at.getTime() + Math.min(600_000, 5000 * 2 ** (message.attempts - 1))), processedAt: null, lastError: "Delivery failed; retry scheduled." }));
    return true;
  }

  private async send(organizationId: string, notificationId: string, signal: AbortSignal) {
    const loaded = await this.work.run(async (ports) => ({ notification: await ports.notifications.find(organizationId, notificationId),
      slug: await ports.organizationSlug(organizationId), recipients: await ports.notifications.recipientNames(organizationId, notificationId) }));
    // A notification that no longer exists or whose organization left the channel is simply not sent.
    if (!loaded.notification || !loaded.slug || !this.channel.enabledFor(organizationId, loaded.slug)) return;
    await this.channel.send({ notification: loaded.notification, organizationSlug: loaded.slug, recipients: loaded.recipients, signal });
  }
}
