import type { EntityManager, MikroORM } from "@mikro-orm/core";
import type { ArtifactStore } from "../application/ports/artifact-store";
import type { A2AReconciliationGateway, ReconciliationUnitOfWork } from "../application/ports/reconciliation";
import { SYNC_LEASE_MS } from "../application/ports/reconciliation";
import { terminalTask } from "../domain/task-state";
import { ReconciliationWorker, validateReconciledTask } from "../application/services/reconcile-task";
import { agreesWithStored, judgeRead } from "../application/services/compare-read";
import { SdkReconciliationGateway } from "../adapters/a2a/reconciliation-gateway";
import { agentCredentials } from "./agent-credentials";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { withJobEntityManager } from "../adapters/db/orm";
import { systemActor } from "../application/ports/actor";
import { accessFor } from "./access";
import { lookAgain } from "./agent-approvals";
import { createTaskObserver } from "./task-persistence";
import { eventDigest } from "../application/services/event-identity";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { effectiveTaskDiscovery, DEFAULT_TASK_DISCOVERY_MODE } from "../domain/discovery-mode";
import { taskDiscoveryCap } from "./runtime-config";
import { storedId } from "../application/services/storable-event";
import { tenantToStoreUnder } from "../application/services/stored-task";
import { eventSubject } from "../application/services/task-projection";

/** What mode an agent is in now: its own setting under the deployment cap, read each time so a change takes effect without a restart. */
export const discoveryPolicy = () => ({ mode: (agent: { taskDiscovery?: "off" | "browse" | "auto" }) => effectiveTaskDiscovery(agent.taskDiscovery ?? DEFAULT_TASK_DISCOVERY_MODE, taskDiscoveryCap()) });

/** The read is not stored. `known`: it agrees with what is. */
class ThrownAway extends Error { constructor(readonly known: boolean) { super(); } }
/** The task is stored already, under a tenant that the agent does not tell apart from this one. */
class StoredUnderOtherTenant extends Error {}
const ACTOR = systemActor("reconciliation");
const portsFor = async (transaction: EntityManager) => createPersistenceRepositories(transaction, await accessFor(transaction, ACTOR));

export function createReconciliationWorker(options: { orm?: MikroORM; store?: ArtifactStore; gateway?: A2AReconciliationGateway } = {}) {
  const work: ReconciliationUnitOfWork = { run: (callback) => withJobEntityManager((em) =>
    em.transactional(async (transaction) => callback(await portsFor(transaction))), options.orm) };
  return new ReconciliationWorker(work, options.gateway ?? new SdkReconciliationGateway(agentCredentials()), {
    ingest: async (cursor, task, event, readAt) => {
      const finalRead = terminalTask(task.state);
      try {
        await createTaskObserver({ organizationId: task.organizationId, agentId: task.agentId, tenant: task.tenant,
          sessionId: cursor.leaseOwner!, requestId: cursor.id, source: "reconcile", finalRead }, {
          orm: options.orm, store: options.store, manageSubscription: false,
          // A final read is its own ledger entry even when an earlier poll returned the same bytes before more chunks arrived.
          ...(finalRead ? { sourceKey: `final:${eventDigest(event)}` } : {}),
          beforeObserve: async (transaction, answer) => {
            const ports = await portsFor(transaction);
            const locked = await ports.tasks.getOrCreate(task, false);
            const throwAway = async () => { throw new ThrownAway(await agreesWithStored(ports, locked, answer, readAt)); };
            if (locked.version !== task.version || !finalRead && terminalTask(locked.state)) await throwAway();
            validateReconciledTask(event, locked);
            // Nothing was stored since the read began, or the version would be another one.
            const read = await judgeRead(ports, locked, answer, cursor.taskId === null);
            const timestamp = (event as { task: { status: { timestamp?: string } } }).task.status.timestamp;
            if (read !== "news" && timestamp && locked.remoteUpdatedAt && Date.parse(timestamp) < locked.remoteUpdatedAt.getTime()) await throwAway();
            if (!(await ports.agents.findById(task.organizationId, task.agentId))?.enabled) throw new Error("Agent disabled.");
            const now = new Date();
            if (!await ports.syncCursors.renew(cursor, now, new Date(now.getTime() + SYNC_LEASE_MS))) throw new Error("Read lease lost.");
            return read;
          },
          onObserved: async (view, _event, transaction) => {
            const ports = await portsFor(transaction);
            if (view.state !== task.state) {
              const current = await ports.tasks.findById(task.organizationId, task.id, false);
              if (current) await ports.subscriptions.sync(current, new Date());
            }
            if (cursor.taskId && terminalTask(view.state)) {
              const now = new Date();
              if (!await ports.syncCursors.finish(cursor, now, { status: "stopped", pageToken: "", lastError: null,
                availableAt: now, lastSyncedAt: readAt })) throw new Error("Read lease lost before commit.");
            }
          },
        })(event);
        return "stored";
      } catch (error) {
        if (!(error instanceof ThrownAway)) throw error;
        if (!error.known) return "outdated";
        // Nothing is stored, so nothing looked at the question. By now it can be a new request: a message that named only the conversation was settled.
        await withJobEntityManager((em) => em.transactional(async (transaction) => lookAgain(transaction, await accessFor(transaction, ACTOR), task.organizationId, task.id, options.store)), options.orm);
        return "known";
      }
    },
    // Automatic discovery: a task found on the agent is stored by no one in particular, under the same lease fence as any read.
    discover: async (cursor, event) => {
      try {
        await createTaskObserver({ organizationId: cursor.organizationId, agentId: cursor.agentId, tenant: cursor.tenant,
          sessionId: cursor.leaseOwner!, requestId: cursor.id, source: "reconcile", origin: "discovered", trackedByUserId: null }, {
          orm: options.orm, store: options.store,
          beforeObserve: async (transaction) => {
            const ports = await portsFor(transaction);
            const agent = await ports.agents.findById(cursor.organizationId, cursor.agentId);
            if (!agent?.enabled) throw new Error("Agent disabled.");
            const { subject, remoteTaskId } = eventSubject(event);
            const identity = { organizationId: cursor.organizationId, agentId: cursor.agentId, tenant: cursor.tenant, remoteTaskId: storedId(remoteTaskId) };
            if (await tenantToStoreUnder(ports, identity, storedId(String(subject.contextId ?? ""))) !== cursor.tenant) throw new StoredUnderOtherTenant();
            const now = new Date();
            if (!await ports.syncCursors.renew(cursor, now, new Date(now.getTime() + SYNC_LEASE_MS))) throw new Error("Read lease lost.");
          },
        })(event);
        return true;
      } catch (error) { if (error instanceof StoredUnderOtherTenant) return false; throw error; }
    },
    report: async (cursor) => {
      await withJobEntityManager((em) => new DatabaseAuditLog(em).append(cursor.organizationId, ACTOR, { action: "task.discovery.found", targetId: cursor.agentId, agentId: cursor.agentId }), options.orm);
    },
    pause: async (cursor, reason) => {
      await withJobEntityManager((em) => em.transactional(async (transaction) => {
        await createPersistenceRepositories(transaction).agents.setTaskDiscovery(cursor.organizationId, cursor.agentId, { taskDiscoveryPausedReason: reason }, new Date());
        await new DatabaseAuditLog(transaction).append(cursor.organizationId, ACTOR, { action: "task.discovery.paused", targetId: cursor.agentId, agentId: cursor.agentId });
      }), options.orm);
    },
  }, undefined, discoveryPolicy());
}
