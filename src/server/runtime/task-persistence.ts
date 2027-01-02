import { ArtifactAccessEntity } from "../adapters/db/entities";
import { openApprovalAskedFor } from "./agent-approvals";
import { externalizeBinary } from "../application/services/protocol-archive";
import { loadPushCredentials } from "./push-config";
import { randomUUID } from "node:crypto";
import type { MikroORM, EntityManager } from "@mikro-orm/core";
import type { ReadVerdict, TaskHead } from "../application/ports/projection";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { ObserveTaskService, eventDigest } from "../application/services/observe-task";
import { TaskQueryService } from "../application/services/task-query";
import { storableEvent, storableMessage } from "../application/services/storable-event";
import { eventSubject } from "../application/services/task-projection";
import { artifactStore } from "./artifact-store";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { DatabaseTaskPeople } from "../adapters/db/task-people-repository";
import { withRequestEntityManager } from "../adapters/db/orm";
import type { JsonValue, TaskEventSource } from "../domain/persistence-model";
import type { StreamMetadata } from "../application/ports/subscriptions";
import type { TaskOrigin } from "../domain/discovery-mode";
import { systemActor, type PersonActor } from "../application/ports/actor";
import { accessFor } from "./access";

export { artifactStore };

/** Task reads as this person sees them, in their organization. Access is loaded once for everything `work` does. */
export async function withTaskQueries<T>(actor: PersonActor, work: (queries: TaskQueryService, organizationId: string) => Promise<T>, orm?: MikroORM, store: ArtifactStore = artifactStore) {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const repositories = createPersistenceRepositories(em, access);
    return work(new TaskQueryService(repositories.tasks, repositories.agents, { people: new DatabaseTaskPeople(em), links: repositories.taskLinks,
      steering: { events: repositories.taskEvents, commands: repositories.commands, store }, canOperate: (task) => access.allows(task.agentId, "operate", task.skillId ?? null) }), actor.organizationId);
  }, orm);
}

export interface ObservationSession {
  skillId?: string | null;
  origin?: TaskOrigin;
  trackedByUserId?: string | null;
  /** The event is the agent's history for the task, loaded on request. */
  historyRefresh?: boolean;
  /** The event is the one-time read of a finished task: its artifacts supersede what was assembled from chunks. */
  finalRead?: boolean;
  organizationId: string;
  agentId: string;
  tenant?: string;
  sessionId: string;
  requestId: string;
  userMessage?: JsonValue;
  source?: TaskEventSource;
  streamMetadata?: StreamMetadata;
  /** When the message left that the event answers. */
  sentAt?: Date | null;
}

/**
 * Shared command/worker ingestion adapter; callers never persist browser events. It answers with the task's header: reading the
 * content back would make every event cost as much as the task is long. It always acts as Taskbay itself: what an agent reports is
 * stored whole, no matter whose request brought it in, and repaired first where the database could not hold it.
 */
export function createTaskObserver(session: ObservationSession, options: {
  orm?: MikroORM; store?: ArtifactStore;
  manageSubscription?: boolean;
  managePush?: boolean;
  sourceKey?: string;
  stableSourceIdentity?: boolean;
  /**
   * Identifies one stream connection. A2A chunks carry no sequence number, and a resubscribed stream starts with
   * a task snapshot rather than replaying, so a chunk on a new connection is new even if its bytes were seen before.
   */
  connectionId?: string;
  /** Runs before the event is stored, as it would be stored, with the repositories that store it. For a read it can answer what that is worth. */
  beforeObserve?: (transaction: EntityManager, event: JsonValue, ports: ReturnType<typeof createPersistenceRepositories>) => Promise<ReadVerdict | undefined | void>;
  /** The tenant under which the task of this event is stored, asked in the transaction that stores the event. Left out, it is the one of the session. */
  tenantOf?: (event: JsonValue, transaction: EntityManager) => Promise<string>;
  onObserved?: (view: TaskHead, event: JsonValue, transaction: EntityManager) => Promise<void>;
} = {}) {
  const occurrences = new Map<string, number>();
  const directThreadId = randomUUID();
  const userMessage = session.userMessage ? storableMessage(session.userMessage) : undefined;
  return async (received: JsonValue): Promise<TaskHead> => withRequestEntityManager(async (em) => {
    const event = storableEvent(received);
    const access = await accessFor(em, systemActor("ingestion"));
    const organization = await createPersistenceRepositories(em, access).organizations.findById(session.organizationId);
    if (!organization) throw new Error("Unknown observation organization.");
    const store = options.store ?? artifactStore;
    const archived = await externalizeBinary(event, organization.id, store);
    const user = userMessage ? await externalizeBinary(userMessage, organization.id, store) : undefined;
    const digest = eventDigest(event);
    const { kind, subject } = eventSubject(event);
    const ordinal = subject.append === true ? (occurrences.get(digest) ?? 0) : 0;
    occurrences.set(digest, ordinal + 1);
    const connection = subject.append === true && options.connectionId ? `:connection:${options.connectionId}` : "";
    return em.transactional(async (transaction) => {
      const ports = createPersistenceRepositories(transaction, access);
      const read = await options.beforeObserve?.(transaction, archived.event, ports) ?? undefined;
      const service = new ObserveTaskService(ports.agents, ports.tasks, ports.taskEvents, ports.outbox, undefined, ports.taskLinks);
      const view = await service.observe({
        ...session, organizationId: organization.id, tenant: await options.tenantOf?.(event, transaction) ?? session.tenant ?? "",
        event: archived.event, originalEventObjectKey: archived.originalEventObjectKey,
        payloadDigest: digest, source: session.source ?? "stream", stableSourceIdentity: options.stableSourceIdentity,
        // A new send/reply is a new observation even if the peer repeats an
        // identical untimestamped snapshot. Retries of that command stay stable.
        read, sourceKey: options.sourceKey ?? `${kind}:${digest}:${ordinal}${connection}${session.source === "command_response" && session.userMessage ? `:command:${session.requestId}` : ""}`,
        directThreadId, userMessage: user?.event,
        userMessagePayloadDigest: userMessage ? eventDigest(userMessage) : undefined,
        userMessageOriginalObjectKey: user?.originalEventObjectKey,
      });
      const files = [archived, ...(user ? [user] : [])];
      const binaries = files.flatMap((file) => file.binaries);
      await ports.objects.claim(organization.id, [
        ...binaries.map((file) => ({ ...file, use: "artifact" as const, ownerId: view.localId })),
        ...files.flatMap((file) => file.original ? [{ ...file.original, use: "original_event" as const, ownerId: view.localId }] : []),
      ], store);
      for (const digest of new Set(binaries.map((file) => file.digest))) {
        await transaction.upsert(ArtifactAccessEntity, {id: randomUUID(), organizationId: organization.id, taskId: view.localId, digest},
          {onConflictFields: ["taskId", "digest"], onConflictAction: "ignore"});
      }
      await options.onObserved?.(view, archived.event, transaction);
      if (view.state.replace("TASK_STATE_", "") === "INPUT_REQUIRED") {
        const waiting = await ports.tasks.findById(organization.id, view.localId, false);
        if (waiting) await openApprovalAskedFor(transaction, access, waiting, store);
      }
      if (options.manageSubscription !== false) {
        const task = await ports.tasks.findById(organization.id, view.localId, false);
        if (task) await ports.subscriptions.sync(task, new Date());
      }
      if (options.managePush ?? Boolean(loadPushCredentials())) {
        const task = await ports.tasks.findById(organization.id, view.localId, false);
        if (task) await ports.push.sync(task, new Date());
      }
      const reconciled = await ports.tasks.findById(organization.id, view.localId, false);
      if (reconciled) await ports.syncCursors.sync(reconciled, new Date());
      return view;
    });
  }, options.orm);
}
