import { ArtifactAccessEntity, UserEntity } from "../adapters/db/entities";
import { openAgentApprovalIfRequested } from "./agent-approvals";
import { externalizeBinary } from "../application/services/protocol-archive";
import { loadPushCredentials } from "./push-config";
import { randomUUID } from "node:crypto";
import type { MikroORM, EntityManager } from "@mikro-orm/core";
import type { TaskHead } from "../application/services/projection-work";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { ObserveTaskService, eventDigest } from "../application/services/observe-task";
import { TaskQueryService } from "../application/services/task-query";
import { eventSubject } from "../application/services/task-projection";
import { bootstrapDefaultLocalOrganization } from "../application/services/bootstrap-default-organization";
import { artifactStore } from "./artifact-store";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { withRequestEntityManager } from "../adapters/db/orm";
import type { JsonValue, TaskEventSource } from "../domain/persistence-model";
import type { StreamMetadata } from "../application/ports/subscriptions";
import type { TaskOrigin } from "../domain/discovery-mode";
import { requestAccessPolicy } from "../adapters/db/security-repository";
import { currentPrincipal } from "../adapters/auth/principal-context";

export { artifactStore };

export async function withTaskQueries<T>(work: (queries: TaskQueryService, organizationId: string) => Promise<T>, orm?: MikroORM, store: ArtifactStore = artifactStore) {
  return withRequestEntityManager(async (em) => {
    const repositories = createPersistenceRepositories(em);
    const principal = currentPrincipal();
    const organization = principal ? await repositories.organizations.findById(principal.organizationId) :
      await bootstrapDefaultLocalOrganization(repositories.organizations);
    if (!organization) throw new Error("Unknown query organization.");
    const names = async (userIds: string[]) => Object.fromEntries((userIds.length ? await em.find(UserEntity, { id: { $in: userIds } }) : []).map((user) => [user.id, user.displayName]));
    const policy = await requestAccessPolicy(em);
    return work(new TaskQueryService(repositories.tasks, repositories.agents, names, { events: repositories.taskEvents, commands: repositories.commands, store }, repositories.taskLinks, (task) => policy?.allows(task.agentId, "operate", task.skillId ?? null) ?? false), organization.id);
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
  organizationId?: string;
  agentId: string;
  tenant?: string;
  sessionId: string;
  requestId: string;
  userMessage?: JsonValue;
  source?: TaskEventSource;
  streamMetadata?: StreamMetadata;
}

/**
 * Shared command/worker ingestion adapter; callers never persist browser events. It answers with the task's header: reading the
 * content back would make every event cost as much as the task is long.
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
  beforeObserve?: (transaction: EntityManager) => Promise<void>;
  onObserved?: (view: TaskHead, event: JsonValue, transaction: EntityManager) => Promise<void>;
} = {}) {
  const occurrences = new Map<string, number>();
  const directThreadId = randomUUID();
  return async (event: JsonValue): Promise<TaskHead> => withRequestEntityManager(async (em) => {
    const repositories = createPersistenceRepositories(em);
    const organization = session.organizationId ? await repositories.organizations.findById(session.organizationId) :
      await bootstrapDefaultLocalOrganization(repositories.organizations);
    if (!organization) throw new Error("Unknown observation organization.");
    const store = options.store ?? artifactStore;
    const archived = await externalizeBinary(event, organization.id, store);
    const user = session.userMessage ? await externalizeBinary(session.userMessage, organization.id, store) : undefined;
    const digest = eventDigest(event);
    const { kind, subject } = eventSubject(event);
    const ordinal = subject.append === true ? (occurrences.get(digest) ?? 0) : 0;
    occurrences.set(digest, ordinal + 1);
    const connection = subject.append === true && options.connectionId ? `:connection:${options.connectionId}` : "";
    return em.transactional(async (transaction) => {
      await options.beforeObserve?.(transaction);
      const ports = createPersistenceRepositories(transaction);
      const service = new ObserveTaskService(ports.agents, ports.tasks, ports.taskEvents, ports.outbox, undefined, ports.taskLinks);
      const view = await service.observe({
        ...session, organizationId: organization.id, tenant: session.tenant ?? "",
        event: archived.event, originalEventObjectKey: archived.originalEventObjectKey,
        payloadDigest: digest, source: session.source ?? "stream", stableSourceIdentity: options.stableSourceIdentity,
        // A new send/reply is a new observation even if the peer repeats an
        // identical untimestamped snapshot. Retries of that command stay stable.
        sourceKey: options.sourceKey ?? `${kind}:${digest}:${ordinal}${connection}${session.source === "command_response" && session.userMessage ? `:command:${session.requestId}` : ""}`,
        directThreadId, userMessage: user?.event,
        userMessagePayloadDigest: session.userMessage ? eventDigest(session.userMessage) : undefined,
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
        // Only the newest prompt can ask for an approval, so the rest of the content stays unread.
        const waiting = await ports.tasks.findById(organization.id, view.localId, false);
        const prompt = waiting && await ports.tasks.latestPrompt(waiting);
        await openAgentApprovalIfRequested(transaction, organization.id, { ...view, messages: prompt ? [prompt] : [], artifacts: [] }, store);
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
