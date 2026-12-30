import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { withJobEntityManager } from "../adapters/db/orm";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { AgentEntity, MembershipEntity, TaskEntity, UserEntity } from "../adapters/db/entities";
import { currentPrincipal } from "../adapters/auth/principal-context";
import type { Access } from "../application/ports/access";
import { systemActor, type PersonActor } from "../application/ports/actor";
import { AuthenticationError } from "../application/ports/identity";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { AcceptCommandService } from "../application/services/accept-command";
import { SystemAccess, personAccess } from "../application/services/access-policy";
import { accessFor } from "./access";
import { understoodExtensions } from "./agent-extensions";
import { artifactStore } from "./artifact-store";
import { DecisionError, DecisionService, loadDecisionDetail } from "../application/services/decisions";
import type { DecisionPorts, DecisionUnitOfWork } from "../application/ports/decisions";
import type { Principal } from "../application/ports/identity";
import type { ProposedAction, DecisionExecutionRecord, DecisionRecord, DecisionRequestRecord, DecisionRevisionRecord } from "../domain/decision-model";
import type { ArtifactStore } from "../application/ports/artifact-store";
import type { JsonValue } from "../domain/persistence-model";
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
  edit: actionSchema.optional(), delegateMembershipId: uuid.optional() }).strict();

/** The schema already bounds the action; this only narrows the parsed JSON for the domain type. */
export const toAction = (action: z.infer<typeof actionSchema>): ProposedAction => action.kind === "send_data"
  ? { kind: "send_data", form: JSON.parse(JSON.stringify(action.form)) as Record<string, JsonValue>, values: JSON.parse(JSON.stringify(action.values)) as Extract<ProposedAction, { kind: "send_data" }>["values"] }
  : { kind: action.kind, text: action.text, ...(action.data ? { data: JSON.parse(JSON.stringify(action.data)) as Record<string, JsonValue> } : {}) };

export function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new DecisionError(parsed.error.issues.map((issue) => issue.message).join("; "), 400);
  return parsed.data;
}

/** For the workflow code, which does not take the actor as an argument yet. */
export function requirePrincipal(): Principal {
  const principal = currentPrincipal();
  if (!principal) throw new AuthenticationError();
  return principal;
}

type EntityManagerLike = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];
/** Reads the task of a request that was already authorized. Nothing else may use it. */
const FACTS = new SystemAccess(systemActor("decision-sweep"));

export function decisionPorts(em: EntityManagerLike, access: Access, store: ArtifactStore = artifactStore): DecisionPorts {
  const repositories = createPersistenceRepositories(em, access);
  const shared = sharedPorts(em, access);
  const audit = new DatabaseAuditLog(em);
  return {
    actor: access.actor, decisions: new MikroOrmDecisionRepository(em), tasks: repositories.tasks, commands: repositories.commands,
    facts: { task: (organizationId, id) => createPersistenceRepositories(em, FACTS).tasks.findById(organizationId, id, false) },
    requireOperate: (agentId, skillId) => access.require(agentId, "operate", skillId), canRead: (agentId, skillId) => access.allows(agentId, "read", skillId),
    canOperate: shared.canOperate, freshen: shared.freshen, notify: shared.notify, audit,
    acceptCommand: (input) => new AcceptCommandService({ store, understoodExtensions: understoodExtensions() }).acceptWithin(
      { ...repositories, access: personAccess(access), audit },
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
export const createDecisionService = (options: { orm?: MikroORM; store?: ArtifactStore } = {}) => new DecisionService(decisionUnitOfWork(options));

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

export function requestView(request: DecisionRequestRecord, context?: RequestContext) {
  return { ...(context ?? {}), id: request.id, requesterUserId: request.requesterUserId, taskId: request.taskId, agentId: request.agentId, tenant: request.tenant, skillId: request.skillId, kind: request.kind,
    status: request.status, title: request.title, summary: request.summary, risk: request.risk, policy: request.policy,
    assignedMembershipId: request.assignedMembershipId, currentRevision: request.currentRevision, expiresAt: request.expiresAt.toISOString(),
    createdAt: request.createdAt.toISOString(), updatedAt: request.updatedAt.toISOString() };
}
export const revisionView = (revision: DecisionRevisionRecord) => ({ id: revision.id, number: revision.number, action: revision.action,
  digest: revision.digest, authorType: revision.authorType, authorUserId: revision.authorUserId, createdAt: revision.createdAt.toISOString() });
export const decisionView = (decision: DecisionRecord) => ({ id: decision.id, requestId: decision.requestId, revisionId: decision.revisionId,
  revisionDigest: decision.revisionDigest, outcome: decision.outcome, rationale: decision.rationale, reviewerUserId: decision.reviewerUserId,
  reviewerMembershipId: decision.reviewerMembershipId, delegateMembershipId: decision.delegateMembershipId, createdAt: decision.createdAt.toISOString() });
export const executionView = (execution: DecisionExecutionRecord) => ({ id: execution.id, decisionId: execution.decisionId,
  revisionId: execution.revisionId, revisionDigest: execution.revisionDigest, commandId: execution.commandId, messageId: execution.messageId,
  status: execution.status, observedTaskState: execution.observedTaskState, observedAt: execution.observedAt?.toISOString() ?? null,
  error: execution.lastError, updatedAt: execution.updatedAt.toISOString() });

/** Visibility mirrors task access: administrators see all, others need a read grant for the request's agent/skill. */
export async function listDecisions(actor: PersonActor, filter: { status?: DecisionRequestRecord["status"]; taskId?: string; mine?: boolean }, options: { orm?: MikroORM } = {}) {
  return withJobEntityManager(async (em) => {
    const { scope } = await accessFor(em, actor);
    const requests = await new MikroOrmDecisionRepository(em).listRequests(actor.organizationId,
      { status: filter.status, taskId: filter.taskId, assignedMembershipId: filter.mine ? actor.membershipId : undefined, scope: scope === "all" ? undefined : scope }, 100);
    const context = await contextFor(em, actor.organizationId, requests);
    return requests.map((request) => requestView(request, context.get(request.id)));
  }, options.orm);
}

export async function readDecision(actor: PersonActor, id: string, options: { orm?: MikroORM; store?: ArtifactStore } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return undefined;
  // Same read ceiling as the task: no agent/skill read grant means the request does not exist for this user.
  const load = () => decisionUnitOfWork(options).run(actor, async (ports) => {
    const found = await loadDecisionDetail(ports, actor.organizationId, id);
    return found && ports.canRead(found.request.agentId, found.request.skillId) ? found : undefined;
  });
  const detail = await load();
  if (!detail) return undefined;
  // Correlate each approved revision with its dispatch and observed task outcome on read.
  const service = createDecisionService(options);
  await Promise.all(detail.decisions.map((decision) => service.refreshExecution(actor.organizationId, decision.id)));
  const fresh = await load();
  if (!fresh) return undefined;
  const context = (await withJobEntityManager((em) => contextFor(em, actor.organizationId, [fresh.request]), options.orm)).get(fresh.request.id);
  return { ...fresh, context, people: await peopleFor(fresh, options.orm) };
}

/** Display names for the people named in a request, keyed by user ID and membership ID (same organization only). */
async function peopleFor(detail: { request: DecisionRequestRecord; revisions: DecisionRevisionRecord[]; decisions: DecisionRecord[] }, orm?: MikroORM) {
  const organizationId = detail.request.organizationId;
  const membershipIds = [...new Set([detail.request.assignedMembershipId, ...detail.decisions.flatMap((d) => [d.reviewerMembershipId, d.delegateMembershipId])]
    .filter((id): id is string => Boolean(id)))];
  return withJobEntityManager(async (em) => {
    const memberships = membershipIds.length ? await em.find(MembershipEntity, { organizationId, id: { $in: membershipIds } }) : [];
    const userIds = [...new Set([detail.request.requesterUserId, ...detail.revisions.map((r) => r.authorUserId), ...detail.decisions.map((d) => d.reviewerUserId),
      ...memberships.map((m) => m.userId)].filter((id): id is string => Boolean(id)))];
    const users = userIds.length ? await em.find(UserEntity, { id: { $in: userIds } }) : [];
    const memberUserIds = new Set((await em.find(MembershipEntity, { organizationId, userId: { $in: userIds } })).map((m) => m.userId));
    const name = new Map(users.filter((user) => memberUserIds.has(user.id)).map((user) => [user.id, user.displayName]));
    const people: Record<string, string> = Object.fromEntries(name);
    for (const membership of memberships) { const label = name.get(membership.userId); if (label) people[membership.id] = label; }
    return people;
  }, orm);
}

/** Enabled operator-capable members who could review this task's agent/skill, for assignment and delegation. */
export async function listEligibleReviewers(actor: PersonActor, taskId: string, options: { orm?: MikroORM } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return undefined;
  return withJobEntityManager(async (em) => {
    const p = decisionPorts(em, await accessFor(em, actor));
    const task = await p.tasks.findById(actor.organizationId, taskId);
    if (!task) return undefined;
    const members = await em.find(MembershipEntity, { organizationId: actor.organizationId, enabled: true, role: { $in: ["admin", "operator"] } }, { refresh: true });
    const users = members.length ? await em.find(UserEntity, { id: { $in: members.map((member) => member.userId) }, enabled: true }) : [];
    const eligible = [];
    for (const member of members) {
      const user = users.find((candidate) => candidate.id === member.userId);
      if (user && await p.canOperate(actor.organizationId, member.id, task.agentId, task.skillId ?? null))
        eligible.push({ membershipId: member.id, displayName: user.displayName, role: member.role, self: member.id === actor.membershipId });
    }
    return eligible.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, options.orm);
}

export function detailView(detail: NonNullable<Awaited<ReturnType<typeof readDecision>>>, { userId, membershipId, role }: PersonActor) {
  return { request: requestView(detail.request, detail.context), revisions: detail.revisions.map(revisionView),
    decisions: detail.decisions.map(decisionView), executions: detail.executions.map(executionView), people: detail.people,
    viewer: { userId, membershipId, role } };
}
