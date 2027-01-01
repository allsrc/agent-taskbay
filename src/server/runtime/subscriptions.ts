import { randomUUID } from "node:crypto";
import type { MikroORM } from "@mikro-orm/core";
import type { ArtifactStore } from "../application/ports/artifact-store";
import type { A2ASubscriptionGateway, SubscriptionUnitOfWork } from "../application/ports/subscriptions";
import { SubscriptionWorker } from "../application/services/observe-subscription";
import { SUBSCRIPTION_LEASE_MS } from "../application/ports/subscriptions";
import { observationPaused } from "../domain/task-state";
import { SdkSubscriptionGateway } from "../adapters/a2a/subscription-gateway";
import { agentCredentials } from "./agent-credentials";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { DatabaseTaskPeople } from "../adapters/db/task-people-repository";
import { withJobEntityManager, withRequestEntityManager } from "../adapters/db/orm";
import { createTaskObserver } from "./task-persistence";
import { findNamedTask } from "../application/services/stored-task";
import { CommandError } from "../application/services/task-command";
import { TaskQueryService } from "../application/services/task-query";
import { systemActor, type PersonActor } from "../application/ports/actor";
import { accessFor } from "./access";

export function createSubscriptionWorker(options: { orm?: MikroORM; store?: ArtifactStore; gateway?: A2ASubscriptionGateway } = {}) {
  const work: SubscriptionUnitOfWork = { run: (callback) => withJobEntityManager((em) =>
    em.transactional(async (transaction) => callback(createPersistenceRepositories(transaction, await accessFor(transaction, systemActor("subscription"))))), options.orm) };
  return new SubscriptionWorker(work, options.gateway ?? new SdkSubscriptionGateway(agentCredentials()), {
    open: (lease, task, agent, streamMetadata) => {
      let paused = false;
      const observer = createTaskObserver({ organizationId: task.organizationId, agentId: task.agentId, tenant: task.tenant,
        sessionId: lease.leaseOwner!, requestId: lease.id, source: "stream", streamMetadata }, {
        orm: options.orm, store: options.store, manageSubscription: false, // An agent that replays is counted across connections, so what it sends again is recognised.
        connectionId: agent.streamReplaysChunks ? undefined : randomUUID(),
        onObserved: async (view, _event, transaction) => {
          const ports = createPersistenceRepositories(transaction, await accessFor(transaction, systemActor("subscription")));
          const now = new Date();
          paused = observationPaused(view.state);
          const owned = paused
            ? await ports.subscriptions.finish(lease, now, { status: "stopped", lastError: null, availableAt: now })
            : await ports.subscriptions.renew(lease, now, new Date(now.getTime() + SUBSCRIPTION_LEASE_MS));
          if (!owned) throw new Error("Subscription lease lost before ingestion commit.");
        },
      });
      return async (event) => { await observer(event); return paused; };
    },
  });
}

/** Explicit browser reconnect only resolves a known durable, scoped task. */
export async function ensureTaskSubscription(actor: PersonActor, agentId: string, tenant: string, remoteTaskId: string, orm?: MikroORM) {
  return withRequestEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    const ports = createPersistenceRepositories(transaction, access);
    const task = await findNamedTask(ports, { organizationId: actor.organizationId, agentId, tenant, remoteTaskId });
    if (!task) throw new CommandError("No observed task in this agent and tenant scope.", 404);
    access.require(task.agentId, "operate", task.skillId ?? null);
    // Use the same task -> subscription lock order as ingestion.
    const locked = await ports.tasks.getOrCreate(task);
    await ports.subscriptions.sync(locked, new Date());
    return locked.id;
  }), orm);
}

/** One poll of an open stream. Access is loaded here, on every poll, or a stream would outlive the access of the person reading it. */
export async function readTaskFeed(actor: PersonActor, localId: string, after: number, orm?: MikroORM) {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const ports = createPersistenceRepositories(em, access);
    const { organizationId } = actor;
    const task = await ports.tasks.findById(organizationId, localId);
    if (!task) throw new CommandError("Task not found.", 404);
    return { task, events: await ports.taskEvents.readFeed(organizationId, localId, after, 100),
      // Everything a task's detail says, except steering: that reads the whole ledger, which is too much for every poll.
      view: await new TaskQueryService(ports.tasks, ports.agents, { people: new DatabaseTaskPeople(em), links: ports.taskLinks,
        canOperate: (found) => access.allows(found.agentId, "operate", found.skillId ?? null) }).detail(organizationId, localId),
      subscription: await ports.subscriptions.findByTaskId(organizationId, localId) };
  }, orm);
}
