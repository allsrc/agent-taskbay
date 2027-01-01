import { advertisedTenants, cardDefaultTenant, cardInterfaces } from "../../../shared/connection-interface";
import { sameConversation } from "../../domain/conversation";
import type { TaskRecord } from "../../domain/persistence-model";
import type { AgentRepository, TaskCommandRepository, TaskRepository } from "../ports/persistence";

export interface RemoteTaskIdentity { organizationId: string; agentId: string; tenant: string; remoteTaskId: string }
interface Ports {
  agents: Pick<AgentRepository, "findLatestCardSnapshot">;
  tasks: Pick<TaskRepository, "findById" | "findManyByRemoteIds" | "findUnderOtherTenant">;
}

/**
 * The same task of the agent in a row under another tenant that means the same to it: none, where this one is the agent's default, or any
 * other that its card does not name. Without the task's content.
 */
async function underOtherTenant({ agents, tasks }: Ports, identity: RemoteTaskIdentity): Promise<TaskRecord | undefined> {
  const { organizationId, agentId, tenant, remoteTaskId } = identity;
  const card = (await agents.findLatestCardSnapshot(agentId))?.normalizedCardJson;
  const [unnamed] = tenant && cardDefaultTenant(card) === tenant ? await tasks.findManyByRemoteIds({ organizationId, agentId, tenant: "", remoteTaskIds: [remoteTaskId] }) : [];
  const id = unnamed?.id ?? await tasks.findUnderOtherTenant(identity, advertisedTenants(cardInterfaces(card)));
  return id === undefined ? undefined : tasks.findById(organizationId, id, false);
}

/**
 * The tenant of the row in which an answer about this task is stored, for the transaction that stores it. Two answers that arrive at the
 * same moment wait for each other here, so the second one sees the row of the first. An agent may have tenants that its card does not name
 * and number the tasks in each, so a task that is known to belong to another conversation is another task.
 */
export async function tenantToStoreUnder(ports: Ports & { tasks: Pick<TaskRepository, "lockRemoteTask"> }, identity: RemoteTaskIdentity, contextId: string): Promise<string> {
  const { organizationId, agentId, tenant, remoteTaskId } = identity;
  await ports.tasks.lockRemoteTask(agentId, remoteTaskId);
  if ((await ports.tasks.findManyByRemoteIds({ organizationId, agentId, tenant, remoteTaskIds: [remoteTaskId] })).length) return tenant;
  const other = await underOtherTenant(ports, identity);
  return other && (!contextId || !other.remoteContextId || sameConversation(contextId, other.remoteContextId)) ? other.tenant : tenant;
}

/**
 * The task that a person names by its ID. Whoever got it as the answer to a message under this tenant may name it that way, also when its
 * row has another one. Otherwise the tenant counts: it may be one where the agent has another task with this ID.
 */
export async function findNamedTask(ports: Ports & { tasks: Pick<TaskRepository, "findByRemoteIdentity">; commands: Pick<TaskCommandRepository, "answeredWith"> }, identity: RemoteTaskIdentity): Promise<TaskRecord | undefined> {
  const task = await ports.tasks.findByRemoteIdentity(identity);
  if (task) return task;
  const other = await underOtherTenant(ports, identity);
  return other && await ports.commands.answeredWith(identity.organizationId, identity.tenant, other.id) ? other : undefined;
}
