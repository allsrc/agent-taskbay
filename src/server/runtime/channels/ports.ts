import type { EntityManager, MikroORM } from "@mikro-orm/core";
import { DatabaseAuditLog } from "../../adapters/db/audit-log";
import { DatabaseChannelRepository } from "../../adapters/db/channel-repository";
import { MikroOrmDecisionRepository } from "../../adapters/db/decision-repository";
import { DatabaseIdentityRepository } from "../../adapters/db/identity-repository";
import { MikroOrmNotificationRepository } from "../../adapters/db/notification-repository";
import { withJobEntityManager } from "../../adapters/db/orm";
import { MikroOrmOutboxRepository } from "../../adapters/db/outbox-repository";
import { MikroOrmWorkflowRepository } from "../../adapters/db/workflow-repository";
import { personActor, type Surface } from "../../application/ports/actor";
import type { ChannelPorts, ChannelUnitOfWork } from "../../application/ports/channels";
import type { DecisionPorts } from "../../application/ports/decisions";
import { loadDecisionDetail } from "../../application/services/decisions";
import { shownQuestion } from "../../application/services/shown-question";
import { unansweredId } from "../../application/services/event-identity";
import { enqueueNotificationEvent } from "../../application/services/notification-fanout";
import type { CardFacts } from "../../domain/card-view";
import { ASSIGNED_TEXT, PRESSES_COUNT, SIGN_IN_TEXT, sharesText, signInTooOld, type DeliveryRecord, type PersonalChannelKind } from "../../domain/channel-model";
import { executionStatus, type DecisionRequestRecord } from "../../domain/decision-model";
import { asksToAct, notificationResolved } from "../../domain/notification-model";
import { barText, stuckText } from "../../../shared/bar-text";
import { accessFor } from "../access";
import { decisionPorts, standings } from "../decisions";
import { sharedPorts } from "../shared-ports";

/** As what a person is asked about when a card or notice of this kind is read. Email has no buttons, so its readers only read. */
const SURFACE: Readonly<Record<PersonalChannelKind, Surface>> = { slack: "slack", teams: "teams", email: "web" };

export function channelUnitOfWork(options: { orm?: MikroORM } = {}): ChannelUnitOfWork {
  return { run: (work) => withJobEntityManager((em) => em.transactional((transaction) => work(channelPorts(transaction))), options.orm) };
}

/** Everything is read when it is asked for, inside the caller's transaction, with the access that the person of the link has now. */
export function channelPorts(em: EntityManager): ChannelPorts {
  const channels = new DatabaseChannelRepository(em), outbox = new MikroOrmOutboxRepository(em);
  const person: ChannelPorts["person"] = async (organizationId, membershipId, surface) => {
    const now = await new DatabaseIdentityRepository(em).resolveMembership(membershipId);
    return now?.organizationId === organizationId ? personActor(now, surface) : undefined;
  };
  /** The channel of a message, and its person. No `reader` when the link ended or the person is off. */
  const open = async (delivery: DeliveryRecord) => {
    const channel = await channels.findById(delivery.channelId), account = await channels.findAccount(delivery.organizationId, delivery.accountId);
    if (!channel || channel.kind === "webhook") return undefined;
    const actor = account?.state === "linked" ? await person(delivery.organizationId, account.membershipId, SURFACE[channel.kind]) : undefined;
    const access = actor && await accessFor(em, actor);
    return { channel, reader: actor && access && { actor, ports: decisionPorts(em, access), shared: sharedPorts(em, access) } };
  };
  type Reader = NonNullable<NonNullable<Awaited<ReturnType<typeof open>>>["reader"]>;
  /** Why this person may not decide it in a chat. The first that applies, by the rule that the approval page uses too, and in its words. */
  const whyNot = async ({ actor, ports }: Reader, request: DecisionRequestRecord, { agent, signedInAt }: Awaited<ReturnType<DecisionPorts["chat"]>>, now: Date) => {
    const { barred, assignedTo, ...standing } = (await standings(ports, [request])).of(request);
    const stuck = { ...standing, ...(assignedTo ? { assignedTo: sharesText(agent.shareAction) ? assignedTo : "someone" } : {}) };
    if (barred) return barText({ ...stuck, barred });
    if (standing.nobodyLeft) return stuckText(stuck);
    if (standing.mayDecide) return signInTooOld(signedInAt, now) ? SIGN_IN_TEXT : null;
    return request.assignedMembershipId && request.assignedMembershipId !== actor.membershipId && actor.role !== "admin" ? ASSIGNED_TEXT : "You can read this, but not decide it.";
  };

  return {
    channels, outbox, person, audit: new DatabaseAuditLog(em),
    notifyEvent: async (organizationId, event) => { await enqueueNotificationEvent(outbox, organizationId, event, new Date()); },
    decisionByKey: async (organizationId, idempotencyKey) => {
      const decision = await new MikroOrmDecisionRepository(em).findDecisionByKey(organizationId, idempotencyKey);
      return decision && { requestId: decision.requestId, reviewerMembershipId: decision.reviewerMembershipId, outcome: decision.outcome };
    },

    async cardFacts(delivery, now): Promise<CardFacts | undefined> {
      const found = await open(delivery);
      const detail = delivery.requestId ? await loadDecisionDetail({ decisions: new MikroOrmDecisionRepository(em) }, delivery.organizationId, delivery.requestId) : undefined;
      const revision = detail?.revisions.find((candidate) => candidate.number === delivery.revision);
      if (!found || !detail || !revision) return undefined;
      const { request, decisions, executions } = detail, { channel, reader } = found;
      const facts: CardFacts = { clickKey: delivery.clickKey, revision: revision.number, edition: delivery.wanted, request, action: revision.action, agent: { name: "", shareAction: "never" }, question: null,
        person: null, decided: null, delivery: null, askedBefore: null, requestedBy: null, writtenBy: null, reply: delivery.reply as CardFacts["reply"], channel: { takesPresses: PRESSES_COUNT.has(channel.state), heard: channel.heardAt !== null } };
      if (!reader?.ports.canRead(request.agentId, request.skillId)) return facts;
      const chat = await reader.ports.chat(request.organizationId, request.agentId, reader.actor.membershipId);
      // Handing it to somebody settles nothing, and an older "send it back" is not why a request ran out.
      const settled = ["approved", "rejected", "changes_requested"].includes(request.status) ? decisions.filter((decision) => decision.outcome !== "delegate").at(-1) : undefined;
      const sent = executions.at(-1), command = sent && await reader.ports.commands.findById(sent.organizationId, sent.commandId);
      const people = await reader.shared.names(request.organizationId, [request.requesterUserId, revision.authorUserId].filter((id) => id !== null), []);
      const name = (userId: string | null) => userId && (people[userId] ?? "Unknown user");
      return { ...facts, agent: chat.agent, question: await shownQuestion(reader.ports.questions, request, revision, now) ?? null, person: { why: await whyNot(reader, request, chat, now) }, requestedBy: name(request.requesterUserId), writtenBy: name(revision.authorUserId),
        decided: settled ? { outcome: settled.outcome, by: await reader.shared.displayName(request.organizationId, settled.reviewerMembershipId) } : null,
        // From the message itself: the stored execution follows it only when somebody looks at the approval.
        delivery: command ? executionStatus(command.status) : null };
    },

    async notice(delivery) {
      const notifications = new MikroOrmNotificationRepository(em);
      const notification = delivery.notificationId ? await notifications.find(delivery.organizationId, delivery.notificationId) : undefined;
      const reader = notification && (await open(delivery))?.reader;
      if (!notification) return undefined;
      const nothing = { agent: null, approval: null, about: null };
      if (!reader) return { ...notification, ...nothing, stillUseful: false };
      if (!notification.taskId) return { ...notification, ...nothing, stillUseful: true };
      const { organizationId, taskId, subjectId, kind } = notification, { membershipId } = reader.actor;
      const task = await reader.shared.tasks.findById(organizationId, taskId, false);
      if (!task) return { ...notification, ...nothing, stillUseful: false };
      // Whoever may read the task may read its approval.
      const request = subjectId && kind.startsWith("approval.") ? await reader.ports.decisions.findRequest(organizationId, subjectId) : undefined;
      const requestOpen = subjectId !== null && (await notifications.openRequests(organizationId, [subjectId], new Date())).has(subjectId);
      // Handed to somebody else since. An administrator may still decide it, but it was not given to them either.
      const handed = requestOpen && request !== undefined && request.assignedMembershipId !== null && request.assignedMembershipId !== membershipId && (kind === "approval.assigned" || reader.actor.role !== "admin");
      const done = asksToAct(kind) && notificationResolved(kind, { taskState: task.state, requestOpen,
        // Whoever had the task before is told that it moved, although it is not theirs any more.
        owned: kind === "task.escalated" || (await new MikroOrmWorkflowRepository(em).findAssignment(organizationId, taskId))?.assigneeMembershipId === membershipId });
      return { ...notification, stillUseful: !done && !handed, agent: (await reader.ports.chat(organizationId, task.agentId, membershipId)).agent,
        approval: request ? { risk: request.risk, expiresAt: request.expiresAt } : null, about: request ? request.title : task.title?.trim() || null };
    },

    async everyoneElseAt(organizationId, requestId, revision) {
      const waiting = await outbox.findById(organizationId, unansweredId(requestId, revision));
      return waiting?.status === "pending" || waiting?.status === "processing" ? waiting.availableAt : null;
    },
  };
}
