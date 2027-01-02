import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import type { ApprovalBlock } from "../../shared/approval-block";
import type { DecisionDetail, DecisionRequestView, DecisionView, ReviewerOption, ReviewerStanding } from "../../shared/decision-types";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { AgentEntity, MembershipEntity, SecurityAuditEntity, TaskEntity, UserEntity } from "../adapters/db/entities";
import type { Access } from "../application/ports/access";
import { systemActor, type PersonActor } from "../application/ports/actor";
import { AuthorizationError } from "../application/ports/identity";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { AcceptCommandService } from "../application/services/accept-command";
import { barFor, loadEditBlocks, loadInvolvement, loadStuck, reviewerStanding, sendBlock } from "../application/services/approval-gate";
import { SystemAccess, personAccess } from "../application/services/access-policy";
import { accessFor } from "./access";
import { understoodExtensions } from "./agent-extensions";
import { developmentSignIn, selfReviewAllowed } from "./approval-policy";
import { artifactStore } from "./artifact-store";
import { shownQuestion } from "../application/services/shown-question";
import { DecisionError, DecisionService, loadDecisionDetail, withRejection } from "../application/services/decisions";
import type { DecisionPorts, DecisionUnitOfWork } from "../application/ports/decisions";
import type { ProposedAction, DecisionExecutionRecord, DecisionRecord, DecisionRequestRecord, DecisionRevisionRecord } from "../domain/decision-model";
import { barReason, involvement } from "../domain/review-rule";
import type { ArtifactStore } from "../application/ports/artifact-store";
import type { JsonValue } from "../domain/persistence-model";
import { eligibleMembers } from "./reviewers";
import { sharedPorts } from "./shared-ports";

const actionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("send_message"), text: z.string().min(1).max(20_000), data: z.record(z.string(), z.unknown()).optional() }).strict(),
  // Content is validated against the form subset by the domain service; the schema only bounds the shape.
  z.object({ kind: z.literal("send_data"), form: z.record(z.string(), z.unknown()), values: z.record(z.string(), z.unknown()) }).strict(),
]);
const outcome = z.enum(["approve", "reject", "edit", "request_changes", "delegate"]);
const uuid = z.string().uuid();

export const openDecisionSchema = z.object({
  taskId: uuid, requestKey: z.string().min(1).max(255).optional(), title: z.string().min(1).max(300), summary: z.string().max(4000).default(""),
  risk: z.enum(["low", "medium", "high"]).default("medium"), action: actionSchema, expiresAt: z.string().datetime(),
  assignedMembershipId: uuid.nullish(),
  policy: z.object({ allowedOutcomes: z.array(outcome).min(1).optional(), separationOfDuties: z.boolean().optional() }).strict().optional(),
}).strict();
export const reviseDecisionSchema = z.object({ action: actionSchema, expectedRevision: z.number().int().min(1) }).strict();
export const decideSchema = z.object({ outcome, rationale: z.string().max(4000).default(""), expectedRevision: z.number().int().min(1),
  edit: actionSchema.optional(), question: z.string().min(1).max(255).optional(), delegateMembershipId: uuid.optional() }).strict();

/** The schema already bounds the action; this only narrows the parsed JSON for the domain type. */
export const toAction = (action: z.infer<typeof actionSchema>): ProposedAction => action.kind === "send_data"
  ? { kind: "send_data", form: JSON.parse(JSON.stringify(action.form)) as Record<string, JsonValue>, values: JSON.parse(JSON.stringify(action.values)) as Extract<ProposedAction, { kind: "send_data" }>["values"] }
  : { kind: action.kind, text: action.text, ...(action.data ? { data: JSON.parse(JSON.stringify(action.data)) as Record<string, JsonValue> } : {}) };

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new DecisionError(parsed.error.issues.map((issue) => issue.message).join("; "), 400);
  return parsed.data;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type EntityManagerLike = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];
/** Reads the task of a request that was already authorized. Nothing else may use it. */
const FACTS = new SystemAccess(systemActor("decision-sweep"));

export function decisionPorts(em: EntityManagerLike, access: Access, store: ArtifactStore = artifactStore): DecisionPorts {
  const repositories = createPersistenceRepositories(em, access);
  const shared = sharedPorts(em, access);
  const audit = new DatabaseAuditLog(em);
  const gate = new DatabaseApprovalGate(em);
  const facts = createPersistenceRepositories(em, FACTS);
  const operators: DecisionPorts["operators"] = (organizationId, { agentId, skillId }, only) => eligibleMembers(em, organizationId, { agentId, skillId }, "operate", only);
  return {
    actor: access.actor, decisions: new MikroOrmDecisionRepository(em), tasks: repositories.tasks, commands: repositories.commands,
    facts: { task: (organizationId, id) => facts.tasks.findById(organizationId, id, false) }, questions: facts,
    requireOperate: (agentId, skillId) => access.require(agentId, "operate", skillId), canRead: (agentId, skillId) => access.allows(agentId, "read", skillId),
    mayOperate: (agentId, skillId) => access.allows(agentId, "operate", skillId),
    operators, gate,
    nameOf: async (organizationId, id) => {
      const member = await em.findOne(MembershipEntity, { organizationId, id });
      return member ? (await em.findOne(UserEntity, { id: member.userId }))?.displayName : undefined;
    },
    chat: async (organizationId, agentId, membershipId) => {
      const agent = await repositories.agents.findById(organizationId, agentId);
      return { agent: { name: await shared.agentName(organizationId, agentId), shareAction: (agent?.enabled ? agent.shareAction : undefined) ?? "never" },
        signedInAt: developmentSignIn() ? "development" : (await em.findOne(MembershipEntity, { id: membershipId, organizationId }, { refresh: true }))?.signedInAt ?? null };
    },
    freshen: shared.freshen, notify: shared.notify, audit,
    acceptCommand: (input) => new AcceptCommandService({ store, understoodExtensions: understoodExtensions(), selfReview: selfReviewAllowed() }).acceptWithin(
      { ...repositories, access: personAccess(access), audit, gate, operators },
      { agentId: input.agentId, tenant: input.tenant, action: "send", skillId: input.skillId ?? undefined, ...(input.parts ? { parts: input.parts } : { text: input.text }),
        taskId: input.taskRemoteId, contextId: input.contextId || undefined, messageId: input.messageId,
        // The approved revision's identity travels with the message so a cooperating agent can verify what it was approved to do.
        config: { metadata: { ...(input.data ? { decision: input.data } : {}), approval: input.approval } } },
      input.idempotencyKey, { requestId: input.approval.requestId }),
  };
}

export function decisionUnitOfWork(options: { orm?: MikroORM; store?: ArtifactStore } = {}): DecisionUnitOfWork {
  return { run: (actor, work) => withJobEntityManager((em) => em.transactional(async (transaction) =>
    work(decisionPorts(transaction, await accessFor(transaction, actor), options.store))), options.orm) };
}
export const createDecisionService = (options: { orm?: MikroORM; store?: ArtifactStore } = {}) => new DecisionService(decisionUnitOfWork(options), undefined, selfReviewAllowed());

export interface RequestContext { agentName: string; taskTitle: string | null; taskState: string | null; taskRemoteId: string | null }

/** Display-only names for requests the caller can already see; no extra access is granted by them. */
async function contextFor(em: EntityManagerLike, organizationId: string, requests: DecisionRequestRecord[]) {
  const agentIds = [...new Set(requests.map((request) => request.agentId))];
  const taskIds = [...new Set(requests.map((request) => request.taskId))];
  const agents = agentIds.length ? await em.find(AgentEntity, { organizationId, id: { $in: agentIds } }) : [];
  const tasks = taskIds.length ? await em.find(TaskEntity, { organizationId, id: { $in: taskIds } }) : [];
  return new Map(requests.map((request): [string, RequestContext] => {
    const agent = agents.find((candidate) => candidate.id === request.agentId);
    const task = tasks.find((candidate) => candidate.id === request.taskId);
    return [request.id, { agentName: agent?.nickname || agent?.displayName || agent?.cardUrl || "Agent", taskTitle: task?.title ?? null,
      taskState: task?.state ?? null, taskRemoteId: task?.remoteTaskId ?? null }];
  }));
}

export function requestView(request: DecisionRequestRecord, context?: RequestContext, viewer?: ReviewerStanding): DecisionRequestView {
  return { ...(context ?? {}), ...(viewer ? { viewer } : {}), id: request.id, requesterUserId: request.requesterUserId, taskId: request.taskId, agentId: request.agentId, tenant: request.tenant, skillId: request.skillId, kind: request.kind,
    status: request.status, title: request.title, summary: request.summary, risk: request.risk, policy: { ...request.policy, allowedOutcomes: withRejection(request.policy.allowedOutcomes) },
    assignedMembershipId: request.assignedMembershipId, currentRevision: request.currentRevision, expiresAt: request.expiresAt.toISOString(),
    createdAt: request.createdAt.toISOString(), updatedAt: request.updatedAt.toISOString() };
}
export const revisionView = (revision: DecisionRevisionRecord) => ({ id: revision.id, number: revision.number, action: revision.action,
  digest: revision.digest, authorType: revision.authorType, authorUserId: revision.authorUserId, createdAt: revision.createdAt.toISOString() });
export const decisionView = (decision: DecisionRecord, via?: DecisionView["via"]): DecisionView => ({ ...(via ? { via } : {}), id: decision.id, requestId: decision.requestId, revisionId: decision.revisionId,
  revisionDigest: decision.revisionDigest, outcome: decision.outcome, rationale: decision.rationale, reviewerUserId: decision.reviewerUserId,
  reviewerMembershipId: decision.reviewerMembershipId, delegateMembershipId: decision.delegateMembershipId,
  selfReview: decision.policy.selfReview ?? false, createdAt: decision.createdAt.toISOString() });
export const executionView = (execution: DecisionExecutionRecord) => ({ id: execution.id, decisionId: execution.decisionId,
  revisionId: execution.revisionId, revisionDigest: execution.revisionDigest, commandId: execution.commandId, messageId: execution.messageId,
  status: execution.status, observedTaskState: execution.observedTaskState, observedAt: execution.observedAt?.toISOString() ?? null,
  error: execution.lastError, updatedAt: execution.updatedAt.toISOString() });

const openRequest = (request: DecisionRequestRecord, now: Date) => ["pending", "changes_requested"].includes(request.status) && request.expiresAt > now;

/** What the person these ports are bound to may do with each request of their own organization, and who caused the work. The number of queries does not grow with the page. */
export async function standings({ actor, gate, decisions, mayOperate, operators, nameOf }: DecisionPorts, requests: readonly DecisionRequestRecord[]) {
  // An administrator needs no grant, so nothing below would notice a request of another organization.
  if (actor.kind !== "person" || requests.some((request) => request.organizationId !== actor.organizationId)) throw new AuthorizationError();
  const { organizationId } = actor;
  const involved = await loadInvolvement({ gate, requests: decisions }, organizationId, requests);
  const selfReview = selfReviewAllowed(), now = new Date();
  const pending = [...new Set(requests.filter((request) => request.status === "pending").map((request) => request.taskId))];
  const notEditable = selfReview ? undefined : await loadEditBlocks(gate, organizationId, pending, actor.userId, now);
  const standing = (request: DecisionRequestRecord) => reviewerStanding(request, { actor, now, selfReview, mayOperate: mayOperate(request.agentId, request.skillId),
    part: involved.part(request, actor.userId), likely: involved.likely(request.taskId, actor.userId), editable: !notEditable?.has(request.taskId) });
  // Where this person may not decide, somebody else should be able to.
  const waiting = requests.filter((request) => openRequest(request, now) && !standing(request).mayDecide);
  const stuck = await loadStuck({ operators, nameOf }, organizationId, waiting, involved, selfReview);
  return { contributors: involved.contributors, of: (request: DecisionRequestRecord): ReviewerStanding => ({ ...standing(request), ...stuck.get(request.id) }) };
}

/** Visibility mirrors task access: administrators see all, others need a read grant for the request's agent/skill. With `taskId`, each says what the person may do. */
export async function listDecisions(actor: PersonActor, filter: { status?: DecisionRequestRecord["status"]; taskId?: string; mine?: boolean }, options: { orm?: MikroORM } = {}) {
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const { scope } = access;
    const ports = decisionPorts(em, access);
    const requests = await ports.decisions.listRequests(actor.organizationId,
      { status: filter.status, taskId: filter.taskId, assignedMembershipId: filter.mine ? actor.membershipId : undefined, scope: scope === "all" ? undefined : scope }, 100);
    const context = await contextFor(em, actor.organizationId, requests);
    const viewer = filter.taskId ? await standings(ports, requests) : undefined;
    return requests.map((request) => requestView(request, context.get(request.id), viewer?.of(request)));
  }, options.orm);
}

/**
 * The open requests in a task's conversation that this person may read, and why the server would refuse a message from them now.
 * It asks the same function that accepts messages, so a screen that follows `block` never promises something else.
 */
export async function readConversationApprovals(actor: PersonActor, taskId: string, options: { orm?: MikroORM } = {}): Promise<{ decisions: DecisionRequestView[]; block: ApprovalBlock | null } | undefined> {
  if (!UUID.test(taskId)) return undefined;
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const ports = decisionPorts(em, access);
    const task = await ports.tasks.findById(actor.organizationId, taskId);
    if (!task) return undefined;
    const target = { taskId: task.remoteTaskId ?? null, contextId: task.remoteContextId ?? null, referenceTaskIds: [] };
    const block = await sendBlock({ ...ports, access }, selfReviewAllowed(), task.agentId, target, new Date());
    const open = block?.kind === "approval_open" ? await ports.decisions.listRequests(actor.organizationId, { ids: block.requests.map((request) => request.id) }, 100) : [];
    const context = await contextFor(em, actor.organizationId, open);
    const viewer = await standings(ports, open);
    return { block, decisions: open.map((request) => requestView(request, context.get(request.id), viewer.of(request))) };
  }, options.orm);
}

export async function readDecision(actor: PersonActor, id: string, options: { orm?: MikroORM; store?: ArtifactStore } = {}) {
  if (!UUID.test(id)) return undefined;
  // Same read ceiling as the task: no agent/skill read grant means the request does not exist for this user.
  const load = () => decisionUnitOfWork(options).run(actor, async (ports) => {
    const found = await loadDecisionDetail(ports, actor.organizationId, id);
    if (!found || !ports.canRead(found.request.agentId, found.request.skillId)) return undefined;
    const viewer = await standings(ports, [found.request]);
    const contributors = viewer.contributors(found.request.taskId);
    const starter = contributors.find((contributor) => contributor.started);
    const task = await ports.facts.task(actor.organizationId, found.request.taskId);
    return { ...found, viewer: viewer.of(found.request), origin: { startedByUserId: starter?.userId ?? null, ...(starter?.likely ? { likely: true } : {}), outside: !contributors.length && task?.origin === "discovered" } };
  });
  const detail = await load();
  if (!detail) return undefined;
  // Correlate each approved revision with its dispatch and observed task outcome on read.
  const service = createDecisionService(options);
  await Promise.all(detail.decisions.map((decision) => service.refreshExecution(actor.organizationId, decision.id)));
  const fresh = await load();
  if (!fresh) return undefined;
  const context = (await withJobEntityManager((em) => contextFor(em, actor.organizationId, [fresh.request]), options.orm)).get(fresh.request.id);
  return { ...fresh, context, people: await peopleFor(fresh, options.orm), via: await viaOf(actor.organizationId, fresh.decisions, options.orm), question: await questionFor(fresh, actor, options) };
}

/** Which of these decisions were made in a chat, by decision ID. The audit trail is the one place that says so. */
async function viaOf(organizationId: string, decisions: readonly DecisionRecord[], orm?: MikroORM) {
  const facts = decisions.length ? await withJobEntityManager((em) => em.find(SecurityAuditEntity, { organizationId, eventKey: { $in: decisions.map(({ id }) => `decision:${id}`) }, surface: { $in: ["slack", "teams"] } }), orm) : [];
  return new Map(facts.map((fact) => [fact.eventKey.slice("decision:".length), { surface: fact.surface as "slack" | "teams", account: String((fact.dataJson as { externalId?: unknown } | null)?.externalId ?? "") }]));
}

/** What the text of a person would answer, while somebody can still decide about it. A request of the agent is itself its question. */
async function questionFor({ request, revisions }: { request: DecisionRequestRecord; revisions: DecisionRevisionRecord[] }, actor: PersonActor, options: { orm?: MikroORM; store?: ArtifactStore }) {
  const written = revisions.find((revision) => revision.number === request.currentRevision);
  if (!written || request.requesterUserId === null || !openRequest(request, new Date())) return undefined;
  return decisionUnitOfWork(options).run(actor, ({ questions }) => shownQuestion(questions, request.organizationId, { taskId: request.taskId, askedAt: written.createdAt }));
}

/** Display names for the people named in a request, keyed by user ID and membership ID (same organization only). */
async function peopleFor(detail: { origin: { startedByUserId: string | null }; request: DecisionRequestRecord; revisions: DecisionRevisionRecord[]; decisions: DecisionRecord[] }, orm?: MikroORM) {
  const organizationId = detail.request.organizationId;
  const membershipIds = [...new Set([detail.request.assignedMembershipId, ...detail.decisions.flatMap((d) => [d.reviewerMembershipId, d.delegateMembershipId])]
    .filter((id): id is string => Boolean(id)))];
  return withJobEntityManager(async (em) => {
    const memberships = membershipIds.length ? await em.find(MembershipEntity, { organizationId, id: { $in: membershipIds } }) : [];
    const userIds = [...new Set([detail.request.requesterUserId, detail.origin.startedByUserId, ...detail.revisions.map((r) => r.authorUserId), ...detail.decisions.map((d) => d.reviewerUserId),
      ...memberships.map((m) => m.userId)].filter((id): id is string => Boolean(id)))];
    const users = userIds.length ? await em.find(UserEntity, { id: { $in: userIds } }) : [];
    const memberUserIds = new Set((await em.find(MembershipEntity, { organizationId, userId: { $in: userIds } })).map((m) => m.userId));
    const name = new Map(users.filter((user) => memberUserIds.has(user.id)).map((user) => [user.id, user.displayName]));
    const people: Record<string, string> = Object.fromEntries(name);
    for (const membership of memberships) { const label = name.get(membership.userId); if (label) people[membership.id] = label; }
    return people;
  }, orm);
}

/**
 * Enabled operator-capable members who could review this task's agent/skill, for assignment and delegation, with the reason someone may
 * not. It is about the request that is open on the task, or else, and with `forProposal` always, about one that the person asking would open.
 */
export async function listEligibleReviewers(actor: PersonActor, taskId: string, options: { orm?: MikroORM; forProposal?: boolean } = {}): Promise<ReviewerOption[] | undefined> {
  if (!UUID.test(taskId)) return undefined;
  return withJobEntityManager(async (em) => {
    const p = decisionPorts(em, await accessFor(em, actor));
    const task = await p.tasks.findById(actor.organizationId, taskId);
    if (!task) return undefined;
    const now = new Date(), selfReview = selfReviewAllowed();
    const open = options.forProposal ? undefined : (await p.decisions.listRequests(actor.organizationId, { taskId: task.id }, 20)).find((request) => openRequest(request, now));
    const involved = open && await loadInvolvement({ gate: p.gate, requests: p.decisions }, actor.organizationId, [open]);
    const contributors = open ? [] : (await p.gate.contributors(actor.organizationId, [task.id])).get(task.id) ?? [];
    const barred = (userId: string) => open && involved ? barFor(open, involved.part(open, userId), selfReview)
      : barReason(involvement(userId, { requesterUserId: actor.userId, authorUserId: actor.userId }, contributors), { selfReview, separationOfDuties: !selfReview });
    const members = await eligibleMembers(em, actor.organizationId, { agentId: task.agentId, skillId: task.skillId ?? null }, "operate");
    return members.map(({ membershipId, userId, displayName, role }) => ({ membershipId, displayName, role, self: membershipId === actor.membershipId, barred: barred(userId) }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, options.orm);
}

export function detailView(detail: NonNullable<Awaited<ReturnType<typeof readDecision>>>, { userId, membershipId, role }: PersonActor): DecisionDetail {
  return { request: requestView(detail.request, detail.context), revisions: detail.revisions.map(revisionView),
    decisions: detail.decisions.map((decision) => decisionView(decision, detail.via.get(decision.id))), executions: detail.executions.map(executionView), people: detail.people,
    viewer: { userId, membershipId, role, ...detail.viewer }, origin: detail.origin, ...(detail.question ? { question: detail.question } : {}) };
}
