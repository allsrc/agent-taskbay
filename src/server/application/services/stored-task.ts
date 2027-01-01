import { advertisedTenants, cardDefaultTenant, cardInterfaces } from "../../../shared/connection-interface";
import { sameConversation } from "../../domain/conversation";
import type { TaskRecord } from "../../domain/persistence-model";
import type { AgentRepository, TaskCommandRepository, TaskRepository } from "../ports/persistence";

export interface RemoteTaskIdentity { organizationId: string; agentId: string; tenant: string; remoteTaskId: string }
interface Ports {
  agents: Pick<AgentRepository, "findLatestCardSnapshot">;
  tasks: Pick<TaskRepository, "findById" | "findManyByRemoteIds" | "findUnderOtherTenants">;
}
/** `certain`: under the same tenant, so nothing else can make it another task. */
type StoredTask = Pick<TaskRecord, "id" | "tenant" | "remoteContextId"> & { certain: boolean };

/**
 * The rows that can be the same task of the agent under another tenant. No tenant is the agent's default one. Two others are kept apart for
 * certain only if its card names both: to many agents a tenant they do not know means nothing, and they answer with the same task.
 */
async function underOtherTenants({ agents, tasks }: Ports, identity: RemoteTaskIdentity): Promise<StoredTask[]> {
  const rows = await tasks.findUnderOtherTenants(identity);
  if (!rows.length) return [];
  const card = (await agents.findLatestCardSnapshot(identity.agentId))?.normalizedCardJson;
  const named = advertisedTenants(cardInterfaces(card)), standard = cardDefaultTenant(card), asked = identity.tenant || standard;
  return rows.map((row) => ({ ...row, certain: (row.tenant || standard) === asked }))
    .filter((row) => row.certain || !named.includes(asked) || !named.includes(row.tenant || standard))
    .sort((a, b) => Number(b.certain) - Number(a.certain));
}

/**
 * The row in which this task is stored already, under this tenant or under one that may mean the same to the agent. An agent may have tenants
 * that its card does not name and number the tasks in each, so a task that is known to belong to another conversation is another task.
 */
export async function findStoredTask(ports: Ports, identity: RemoteTaskIdentity, contextId = ""): Promise<Pick<StoredTask, "id" | "tenant" | "certain"> | undefined> {
  const { organizationId, agentId, tenant, remoteTaskId } = identity;
  const [exact] = await ports.tasks.findManyByRemoteIds({ organizationId, agentId, tenant, remoteTaskIds: [remoteTaskId] });
  if (exact) return { id: exact.id, tenant, certain: true };
  const others = await underOtherTenants(ports, identity);
  return others.find((row) => sameConversation(contextId, row.remoteContextId)) ?? others.find((row) => !contextId || !row.remoteContextId);
}

/**
 * The tenant of the row in which an answer about this task is stored, for the transaction that stores it. Two answers that arrive at the
 * same moment wait for each other here, so the second one sees the row of the first. `contextId` is what the agent says, never the sender.
 */
export async function tenantToStoreUnder(ports: Ports & { tasks: Pick<TaskRepository, "lockRemoteTask"> }, identity: RemoteTaskIdentity, contextId: string): Promise<string> {
  await ports.tasks.lockRemoteTask(identity.agentId, identity.remoteTaskId);
  return (await findStoredTask(ports, identity, contextId))?.tenant ?? identity.tenant;
}

/**
 * The task that a person names by its ID. Whoever got it as the answer to a message under this tenant may name it that way, also when its
 * row has another one. Otherwise the tenant counts: it may be one where the agent has another task with this ID.
 */
export async function findNamedTask(ports: Ports & { tasks: Pick<TaskRepository, "findByRemoteIdentity">; commands: Pick<TaskCommandRepository, "answeredWith"> }, identity: RemoteTaskIdentity): Promise<TaskRecord | undefined> {
  const task = await ports.tasks.findByRemoteIdentity(identity);
  if (task) return task;
  for (const { id } of await underOtherTenants(ports, identity))
    if (await ports.commands.answeredWith(identity.organizationId, identity.tenant, id)) return ports.tasks.findById(identity.organizationId, id, false);
  return undefined;
}
