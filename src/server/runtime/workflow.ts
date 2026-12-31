import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { withJobEntityManager } from "../adapters/db/orm";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { TaskEntity } from "../adapters/db/entities";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { taskFilter } from "../adapters/db/security-repository";
import { MikroOrmWorkflowRepository } from "../adapters/db/workflow-repository";
import type { Access } from "../application/ports/access";
import type { PersonActor } from "../application/ports/actor";
import type { WorkflowFilter, WorkflowPorts, WorkflowUnitOfWork } from "../application/ports/workflow";
import { authorize } from "../application/services/authorization";
import { TaskWorkflowService, WorkflowError } from "../application/services/task-workflow";
import type { AssignmentEventRecord, EscalationPolicyRecord, TaskAssignmentRecord, TaskNoteRecord } from "../domain/workflow-model";
import { accessFor } from "./access";
import { sharedPorts } from "./shared-ports";

const uuid = z.string().uuid();
export const assignSchema = z.object({ assigneeMembershipId: uuid }).strict();
export const dueSchema = z.object({ dueAt: z.string().datetime().nullable() }).strict();
export const noteSchema = z.object({ body: z.string().min(1).max(4000), noteKey: z.string().min(1).max(255) }).strict();
export const policySchema = z.object({ agentId: uuid.nullable(), targetMembershipId: uuid, enabled: z.boolean() }).strict();

export function parseWorkflowBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new WorkflowError(parsed.error.issues.map((issue) => issue.message).join("; "), 400);
  return parsed.data;
}

type EntityManagerLike = Parameters<Parameters<typeof withJobEntityManager>[0]>[0];
function ports(em: EntityManagerLike, access: Access): WorkflowPorts {
  const shared = sharedPorts(em, access);
  const { agents } = createPersistenceRepositories(em);
  return {
    actor: access.actor, workflow: new MikroOrmWorkflowRepository(em), tasks: shared.tasks, requireOperate: (agentId, skillId) => access.require(agentId, "operate", skillId), canOperate: shared.canOperate,
    hasAgent: async (organizationId, agentId) => Boolean(await agents.findById(organizationId, agentId)),
    isReviewer: shared.isReviewer, freshen: shared.freshen, notify: shared.notify, audit: new DatabaseAuditLog(em),
    names: shared.names,
  };
}
export function workflowUnitOfWork(options: { orm?: MikroORM } = {}): WorkflowUnitOfWork {
  return { run: (actor, work) => withJobEntityManager((em) => em.transactional(async (transaction) => work(ports(transaction, await accessFor(transaction, actor)))), options.orm) };
}
export const createWorkflowService = (options: { orm?: MikroORM } = {}) => new TaskWorkflowService(workflowUnitOfWork(options));

export const assignmentView = (assignment: TaskAssignmentRecord | null) => assignment ? { assigneeMembershipId: assignment.assigneeMembershipId,
  claimedAt: assignment.claimedAt?.toISOString() ?? null, dueAt: assignment.dueAt?.toISOString() ?? null, escalationLevel: assignment.escalationLevel,
  escalatedAt: assignment.escalatedAt?.toISOString() ?? null, updatedAt: assignment.updatedAt.toISOString() } : null;
export const eventView = (event: AssignmentEventRecord) => ({ id: event.id, kind: event.kind, actorUserId: event.actorUserId, fromMembershipId: event.fromMembershipId,
  toMembershipId: event.toMembershipId, dueAt: event.dueAt?.toISOString() ?? null, createdAt: event.createdAt.toISOString() });
export const noteView = (note: TaskNoteRecord) => ({ id: note.id, authorUserId: note.authorUserId, body: note.body, createdAt: note.createdAt.toISOString() });
export const policyView = (policy: EscalationPolicyRecord) => ({ id: policy.id, agentId: policy.agentId, targetMembershipId: policy.targetMembershipId,
  enabled: policy.enabled, updatedAt: policy.updatedAt.toISOString() });

export async function readWorkflow(actor: PersonActor, taskId: string, options: { orm?: MikroORM } = {}) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return undefined;
  const detail = await createWorkflowService(options).detail(actor, taskId);
  if (!detail) return undefined;
  return { assignment: assignmentView(detail.assignment), events: detail.events.map(eventView), notes: detail.notes.map(noteView), people: detail.people,
    viewer: { userId: actor.userId, membershipId: actor.membershipId, role: actor.role } };
}

/** Escalation policies with the people they name; administrators only. */
export async function listPolicies(actor: PersonActor, options: { orm?: MikroORM } = {}) {
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    authorize(access.actor, "administer");
    const p = ports(em, access);
    const policies = await p.workflow.policies(actor.organizationId);
    return { policies: policies.map(policyView), people: await p.names(actor.organizationId, [], policies.map((policy) => policy.targetMembershipId)) };
  }, options.orm);
}

/** Those of these tasks of the organization that the actor may read. */
async function readable(em: EntityManagerLike, access: Access, taskIds: string[]) {
  if (access.scope === "all" || !taskIds.length) return taskIds;
  return (await em.find(TaskEntity, { id: { $in: taskIds }, $and: [taskFilter(access)] }, { fields: ["id"] })).map((task) => task.id);
}

export async function workflowTaskIds(actor: PersonActor, filter: WorkflowFilter, options: { orm?: MikroORM } = {}) {
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    return readable(em, access, await new MikroOrmWorkflowRepository(em).taskIdsFor(actor.organizationId, filter, actor.membershipId, new Date()));
  }, options.orm);
}

/** Assignment summaries for one page of tasks, with the assignee's display name. */
export async function workflowSummaries(actor: PersonActor, taskIds: string[], options: { orm?: MikroORM } = {}) {
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const p = ports(em, access);
    const assignments = await p.workflow.assignmentsFor(actor.organizationId, await readable(em, access, taskIds));
    const people = await p.names(actor.organizationId, [], assignments.flatMap((assignment) => assignment.assigneeMembershipId ? [assignment.assigneeMembershipId] : []));
    return new Map(assignments.map((assignment) => [assignment.taskId, { assigneeMembershipId: assignment.assigneeMembershipId,
      assigneeName: assignment.assigneeMembershipId ? people[assignment.assigneeMembershipId] ?? null : null,
      dueAt: assignment.dueAt?.toISOString() ?? null, escalationLevel: assignment.escalationLevel }]));
  }, options.orm);
}
