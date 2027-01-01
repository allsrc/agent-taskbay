import { randomUUID } from "node:crypto";
import type { MikroORM } from "@mikro-orm/core";
import { withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { takeRateLimit } from "../adapters/db/rate-limit";
import { SdkRemoteTaskGateway } from "../adapters/a2a/remote-task-gateway";
import { agentCredentials } from "./agent-credentials";
import { cardKeeper } from "./agent-discovery";
import { remoteTaskRows, validateTrackedTask, type RemoteTaskRow } from "../application/services/remote-task-rows";
import type { PersonActor } from "../application/ports/actor";
import { authorize } from "../application/services/authorization";
import { DiscoveryError, type RemoteTaskGateway } from "../application/ports/remote-tasks";
import { RemoteRejection } from "../application/ports/remote-errors";
import { ListTasksUnsupported } from "../application/ports/reconciliation";
import { effectiveTaskDiscovery, DEFAULT_TASK_DISCOVERY_MODE } from "../domain/discovery-mode";
import { TASK_STATES } from "../domain/task-state";
import { accessFor } from "./access";
import { taskDiscoveryCap } from "./runtime-config";
import { artifactStore, createTaskObserver } from "./task-persistence";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { advertisedTenants, cardDefaultTenant, cardInterfaces } from "../../shared/connection-interface";
import { object } from "../application/services/task-projection";

export const BROWSE_PAGE_SIZE = 25;
export const MAX_BROWSE_PAGE_SIZE = 50;
const BROWSE_LIMIT_PER_MINUTE = 30;
const TRACK_LIMIT_PER_MINUTE = 20;

export interface BrowseQuery { tenant?: string; contextId?: string; status?: string; pageToken?: string; pageSize?: number }
export interface BrowseRow extends RemoteTaskRow { tracked: boolean; localId: string | null }
export interface DiscoveryOptions { orm?: MikroORM; gateway?: RemoteTaskGateway; store?: ArtifactStore }

/** The tenants that this agent tells apart. */
const tenantsOf = (card: unknown) => advertisedTenants(cardInterfaces(card));

type Em = Parameters<Parameters<typeof withRequestEntityManager>[0]>[0];

/** The agent and the ports to work with, if this person may browse and track its tasks now. */
async function discoverable(em: Em, actor: PersonActor, agentId: string) {
  const access = await accessFor(em, actor);
  authorize(access.actor, "operate");
  const ports = createPersistenceRepositories(em, access);
  const agent = access.discovers(agentId) ? await ports.agents.findById(actor.organizationId, agentId) : undefined;
  if (!agent?.enabled) throw new DiscoveryError("Unknown agent.", 404, "unknown_agent");
  // Browsing shows what the agent's credential can see, which can be more than a skill grant allows, so it needs the whole agent.
  if (!access.allows(agent.id, "operate", null)) throw new DiscoveryError("Browsing and tracking an agent's tasks needs access to the whole agent.", 403, "whole_agent_required");
  const mode = effectiveTaskDiscovery(agent.taskDiscovery ?? DEFAULT_TASK_DISCOVERY_MODE, taskDiscoveryCap());
  if (mode === "off") throw new DiscoveryError("Task discovery is turned off for this agent.", 409, "discovery_disabled");
  return { agent, ports };
}
/** The same, counted against the person's budget. */
async function admit(em: Em, actor: PersonActor, agentId: string, action: "browse" | "track") {
  const admitted = await discoverable(em, actor, agentId);
  await takeRateLimit(em, `discovery:${action}:${actor.membershipId}:${admitted.agent.id}`, action === "browse" ? BROWSE_LIMIT_PER_MINUTE : TRACK_LIMIT_PER_MINUTE);
  return admitted;
}

/** Lists the agent's tasks now. Nothing is stored and nothing is cached. */
export async function browseRemoteTasks(actor: PersonActor, agentId: string, query: BrowseQuery, options: DiscoveryOptions = {}) {
  let tenant = query.tenant ?? "";
  if (tenant.length > 255 || (query.contextId?.length ?? 0) > 255 || (query.pageToken?.length ?? 0) > 4096) throw new DiscoveryError("A filter is too long.", 400, "invalid_request");
  if (query.status && !TASK_STATES.includes(query.status)) throw new DiscoveryError("Unknown task state.", 400, "invalid_request");
  const pageSize = Math.min(Math.max(Math.trunc(query.pageSize ?? BROWSE_PAGE_SIZE), 1), MAX_BROWSE_PAGE_SIZE);
  const { organizationId } = actor;
  const { agent } = await withRequestEntityManager((em) => admit(em, actor, agentId, "browse"), options.orm);
  const gateway = options.gateway ?? new SdkRemoteTaskGateway(agentCredentials(options.orm));
  let page;
  try {
    page = await gateway.list(agent, { tenant, contextId: query.contextId || undefined, status: query.status, pageToken: query.pageToken, pageSize });
  } catch (error) {
    if (error instanceof ListTasksUnsupported) throw new DiscoveryError("This agent does not support listing tasks.", 501, "listing_unsupported");
    if (error instanceof RemoteRejection) throw new DiscoveryError(`The agent refused the request: ${error.kind}.`, 502, error.kind);
    throw new DiscoveryError("The agent could not be reached.", 502, "agent_unavailable");
  }
  tenant = page.tenant ?? tenant;
  const { rows, dropped } = remoteTaskRows(page.tasks, tenant);
  if (!rows.length && dropped) throw new DiscoveryError("The agent returned tasks Taskbay could not read.", 502, "agent_response_invalid");
  const known = await withRequestEntityManager(async (em) => {
    // Checked again: the agent may have taken a while to answer.
    const { ports } = await discoverable(em, actor, agentId);
    const identity = { organizationId, agentId: agent.id, tenant, remoteTaskIds: rows.map((row) => row.taskId) };
    const canonical = await ports.tasks.findManyByRemoteIds(identity);
    const snapshot = tenant ? await ports.agents.findLatestCardSnapshot(agent.id) : undefined;
    const legacy = tenant && cardDefaultTenant(snapshot?.normalizedCardJson) === tenant
      ? await ports.tasks.findManyByRemoteIds({ ...identity, tenant: "" }) : [];
    return [...canonical, ...legacy];
  }, options.orm);
  const byId = new Map<string | null, string>();
  for (const task of known) if (!byId.has(task.remoteTaskId)) byId.set(task.remoteTaskId, task.id);
  const result: BrowseRow[] = rows.map((row) => ({ ...row, tracked: byId.has(row.taskId), localId: byId.get(row.taskId) ?? null }));
  return { rows: result, nextPageToken: page.nextPageToken.length <= 4096 ? page.nextPageToken : "", dropped, tenant };
}

/** The task was stored while the agent was asked for it. */
class StoredMeanwhile extends Error { constructor(readonly localId: string) { super("The task is stored already."); } }

/** Stores one task from the agent and starts following it. Idempotent: a task already stored is returned as it is. */
export async function trackRemoteTask(actor: PersonActor, agentId: string, input: { taskId: string; tenant?: string }, options: DiscoveryOptions = {}) {
  let tenant = input.tenant ?? "";
  if (!input.taskId || input.taskId.length > 255 || tenant.length > 255) throw new DiscoveryError("A task ID of 1 to 255 characters is required.", 400, "invalid_request");
  const { organizationId } = actor;
  const { agent, stored } = await withRequestEntityManager(async (em) => {
    const { agent, ports } = await admit(em, actor, agentId, "track");
    const card = (await ports.agents.findLatestCardSnapshot(agent.id))?.normalizedCardJson;
    const defaultTenant = cardDefaultTenant(card);
    const identity = { organizationId, agentId: agent.id, tenant, remoteTaskId: input.taskId };
    const stored = await ports.tasks.findByRemoteIdentity(identity) ?? (tenant && tenant === defaultTenant
      ? await ports.tasks.findByRemoteIdentity({ ...identity, tenant: "" }) : undefined);
    // A second row for one task would have approvals of its own, and nobody would seem to have a part in them.
    return { agent, stored: stored?.id ?? (card ? await ports.tasks.findUnderOtherTenant(identity, tenantsOf(card)) : undefined) };
  }, options.orm);
  if (stored) return { localId: stored, created: false };

  const gateway = options.gateway ?? new SdkRemoteTaskGateway(agentCredentials(options.orm), cardKeeper(options.orm));
  let event;
  try {
    event = await gateway.get(agent, tenant, input.taskId);
  } catch (error) {
    if (error instanceof RemoteRejection && error.kind === "task_not_found") throw new DiscoveryError("The agent does not have a task with that ID.", 404, "task_not_found_on_agent");
    if (error instanceof RemoteRejection) throw new DiscoveryError(`The agent refused the request: ${error.kind}.`, 502, error.kind);
    throw new DiscoveryError("The agent could not be reached.", 502, "agent_unavailable");
  }
  tenant = typeof object(event).tenant === "string" ? String(object(event).tenant) : tenant;
  const invalid = validateTrackedTask(event, input.taskId, tenant);
  if (invalid) throw new DiscoveryError(invalid, 502, "agent_response_invalid");
  // Resolve the default from the fresh gateway read, not a possibly stale stored card. Re-tracking keeps the canonical row.
  // Access is checked again, because the agent may have taken a while to answer.
  const find = async (em: Em, storing = false) => {
    const { ports } = await discoverable(em, actor, agentId);
    if (storing) await ports.tasks.lockRemoteTask(agent.id, input.taskId);
    const identity = { organizationId, agentId: agent.id, tenant, remoteTaskId: input.taskId };
    return (await ports.tasks.findByRemoteIdentity(identity))?.id
      ?? await ports.tasks.findUnderOtherTenant(identity, tenantsOf((await ports.agents.findLatestCardSnapshot(agent.id))?.normalizedCardJson));
  };
  const existing = await withRequestEntityManager((em) => find(em), options.orm);
  if (existing) return { localId: existing, created: false };

  // The browser contributed only an ID. What is stored is what the agent returned, observed like any other task update.
  const view = await createTaskObserver({ organizationId, agentId: agent.id, tenant, sessionId: randomUUID(), requestId: randomUUID(),
    source: "reconcile", origin: "discovered", trackedByUserId: actor.userId },
  { orm: options.orm, store: options.store ?? artifactStore,
    // And once more in the transaction that stores it: saving its files can take a while too.
    beforeObserve: async (transaction) => { const meanwhile = await find(transaction, true); if (meanwhile) throw new StoredMeanwhile(meanwhile); },
    onObserved: (task, _event, transaction) => new DatabaseAuditLog(transaction).append(organizationId, actor,
    { action: "task.discovery.tracked", targetId: task.localId, eventKey: `track:${task.localId}`, agentId: agent.id, taskId: task.localId }) })(event).catch((error: unknown) => { if (error instanceof StoredMeanwhile) return error; throw error; });
  return { localId: view.localId, created: !(view instanceof StoredMeanwhile) };
}
