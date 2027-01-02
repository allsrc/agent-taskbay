import { createHash, randomUUID } from "node:crypto";
import type { JsonValue, TaskRecord, TaskEventRecord, TaskEventSource } from "../../domain/persistence-model";
import type { TaskOrigin } from "../../domain/discovery-mode";
import { conversationKey } from "../../domain/conversation";
import { terminalTask } from "../../domain/task-state";
import type { AgentRepository, TaskRepository, TaskEventRepository, OutboxRepository } from "../ports/persistence";
import { enqueueTaskFreshness } from "./task-freshness";
import { enqueueNotificationEvent } from "./notification-fanout";
import type { Clock } from "../ports/clock";
import type { StreamMetadata } from "../ports/subscriptions";
import { eventSubject, object } from "./task-projection";

import { eventDigest } from "./event-identity";
import type { TaskLinkRepository } from "../ports/task-links";
import { recordTaskLinks } from "./task-links";
export { canonicalJson, eventDigest } from "./event-identity";
import { ReplayRequired, type ProjectionWork, type ReadVerdict, type TaskHead } from "../ports/projection";
import { applyTaskEvent, replayTaskLedger, TASK_PROJECTOR_VERSION, touchedKeys } from "./versioned-task-projection";

/** More unapplied rows than this are replayed from the start instead of applied one by one. */
const CATCH_UP_LIMIT = 100;

export interface TaskObservation {
  skillId?: string | null;
  /** `discovered` for a task that was started outside Taskbay; absent means `created`. Only used when the task row is first stored. */
  origin?: TaskOrigin;
  /** The person who tracked a discovered task; null when automatic discovery found it. */
  trackedByUserId?: string | null;
  organizationId: string;
  agentId: string;
  tenant: string;
  event: JsonValue;
  payloadDigest?: string;
  originalEventObjectKey?: string;
  source: TaskEventSource;
  sourceKey: string;
  stableSourceIdentity?: boolean;
  sessionId: string;
  requestId: string;
  directThreadId: string;
  userMessage?: JsonValue;
  /** The event is the agent's history for the task, loaded on request: messages only it carries are labelled as agent history. */
  historyRefresh?: boolean;
  /** The event is the one-time read of a finished task: its artifacts supersede what was assembled from chunks. */
  finalRead?: boolean;
  /** The event is a read of a known task: what that is worth beside what is stored. */
  read?: ReadVerdict;
  /** The event answers a message that left at this moment. */
  sentAt?: Date | null;
  userMessagePayloadDigest?: string;
  userMessageOriginalObjectKey?: string;
  streamMetadata?: StreamMetadata;
}

/** A local ID made of what identifies a row, so the same row is found when it is observed again. */
function stableId(identity: string[]) {
  const hex = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A task a person chose to track is not news. One found by automatic discovery notifies only when it is waiting on a person and the agent said so recently. */
export const DISCOVERED_NOTIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
export function suppressFirstSight(input: Pick<TaskObservation, "origin" | "trackedByUserId">, previousState: string, nextState: string, remoteUpdatedAt: Date | null, now: Date) {
  if (input.origin !== "discovered" || previousState !== "TASK_STATE_UNSPECIFIED") return false;
  if (input.trackedByUserId) return true;
  const waiting = nextState === "INPUT_REQUIRED" || nextState === "AUTH_REQUIRED";
  const recent = remoteUpdatedAt !== null && now.getTime() - remoteUpdatedAt.getTime() <= DISCOVERED_NOTIFY_WINDOW_MS;
  return !(waiting && recent);
}

export class ObserveTaskService {
  constructor(
    private readonly agents: AgentRepository,
    private readonly tasks: TaskRepository,
    private readonly events: TaskEventRepository,
    private readonly outbox: OutboxRepository,
    private readonly clock: Clock = { now: () => new Date() },
    private readonly links?: TaskLinkRepository,
  ) {}

  /** The runtime adapter wraps this entire operation in one database transaction. */
  async observe(input: TaskObservation): Promise<TaskHead> {
    const agent = await this.agents.findById(input.organizationId, input.agentId);
    if (!agent) throw new Error("Unknown agent in organization.");
    const { subject, kind, remoteTaskId } = eventSubject(input.event);
    if (kind !== "message" && !remoteTaskId) throw new Error("Task observation requires a remote task ID.");
    const found = this.clock.now();
    const contextId = String(subject.contextId || object(input.userMessage).contextId || "");
    const task = await this.tasks.getOrCreate({
      id: remoteTaskId ? randomUUID() : typeof subject.messageId === "string" && subject.messageId ? await this.directId(input, subject.messageId, contextId) : input.directThreadId,
      organizationId: input.organizationId, agentId: input.agentId, tenant: input.tenant,
      remoteTaskId: remoteTaskId || null, remoteContextId: contextId || null,
      kind: remoteTaskId ? "task" : "message", state: remoteTaskId ? "TASK_STATE_UNSPECIFIED" : "MESSAGE_ONLY",
      title: null, skillId: input.skillId ?? null, ownerUserId: null, ownerTeamId: null, createdAt: found, remoteCreatedAt: null,
      updatedAt: found, remoteUpdatedAt: null, terminalAt: null, version: 1, contentJson: {},
      ...(input.origin === "discovered" ? { origin: "discovered" as const, discoveredAt: found, trackedByUserId: input.trackedByUserId ?? null } : {}),
    }, false);
    // Events of one task wait for each other up to here. So what is stored later has the later time too, and whoever asks what the agent said until a moment gets all of it.
    const now = this.clock.now();
    // A message without a skill needs access to the whole agent, so an answer about a task of one skill crosses nothing.
    if (input.source === "command_response" && input.skillId && input.skillId !== task.skillId)
      throw new Error("Agent response crossed a task skill boundary.");
    const agentName = agent.nickname || agent.displayName || "Agent";
    // Usually the saved state answers everything. A task without one is read whole, once.
    const saved = await this.tasks.loadProjectionWork(task);
    const content = saved ? undefined : object((await this.tasks.findById(input.organizationId, task.id))?.contentJson);
    let head: TaskHead;
    if (saved) head = saved.head;
    else {
      const { messages, artifacts, ...header } = content!;
      void messages; void artifacts;
      head = {
        taskId: task.remoteTaskId ?? task.id, agentId: agent.id, agentName, kind: task.kind === "message" ? "message" : "task", state: task.state,
        createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(), ...header, localId: task.id, tenant: task.tenant, referenceLinks: {},
      };
    }
    let lastUser = saved ? saved.state.lastUser ?? "no-user"
      : String((Array.isArray(content!.messages) ? content!.messages.map(object) : []).filter((message) => message.role === "user").at(-1)?.id ?? "no-user");
    let changed = false;
    const asked = input.sentAt ? (await this.tasks.latestPrompt(task))?.timestamp : undefined;
    const read = asked && Date.parse(asked) > input.sentAt!.getTime() ? "overtaken" : input.read;
    const append = async (event: JsonValue, source: TaskEventSource, sourceKey: string, digest = eventDigest(event), originalEventObjectKey?: string) => {
      const current = eventSubject(event);
      // A new user turn can repeat bytes or an untimestamped lifecycle prompt.
      // Reconnect replays within that turn keep the same epoch and occurrence.
      const timestamp = object(current.subject.status).timestamp;
      const remoteTimestamp = typeof timestamp === "string" && Number.isFinite(Date.parse(timestamp)) ? new Date(timestamp) : null;
      const turnScoped = current.subject.append === true || !remoteTimestamp && ["task", "statusUpdate", "taskStatusUpdate"].includes(current.kind);
      const deduplicationKey = turnScoped && !input.stableSourceIdentity
        ? `${sourceKey}:turn:${createHash("sha256").update(lastUser).digest("hex")}`
        : sourceKey;
      const row: TaskEventRecord = {
        id: randomUUID(), organizationId: input.organizationId, agentId: agent.id, taskId: task.id,
        source, sourceKey: deduplicationKey, eventKind: current.kind, receivedAt: now, remoteTimestamp,
        payloadDigest: digest, payloadJson: {
          event, ...(originalEventObjectKey ? { originalEventObjectKey } : {}),
          ...(input.streamMetadata ? { streamMetadata: { ...input.streamMetadata } } : {}),
          projectionContext: { turnId: lastUser, stableSourceIdentity: Boolean(input.stableSourceIdentity), projectorKey: sourceKey, ...(input.historyRefresh ? { historyRefresh: true } : {}), ...(input.finalRead ? { finalRead: true } : {}), ...(read ? { read } : {}) },
        },
        sessionId: input.sessionId, requestId: input.requestId, traceId: null, projectionVersion: TASK_PROJECTOR_VERSION,
      };
      // An agent that goes back to what it said earlier may say it in the same bytes. Then that is another event.
      const inserted = await this.events.appendIfAbsent(row) ||
        input.read === "news" && await this.events.appendIfAbsent({ ...row, sourceKey: `${deduplicationKey}:again:${now.toISOString()}` });
      if (!inserted) return;
      if (current.kind === "message" && ["ROLE_USER", "user"].includes(String(current.subject.role)))
        lastUser = String(current.subject.messageId ?? sourceKey);
      changed = true;
    };
    if (input.userMessage) {
      const message = object(input.userMessage);
      await append({ message: { ...message, taskId: task.remoteTaskId ?? "", contextId: task.remoteContextId ?? "" } } as JsonValue,
        "command_response", `user:${eventDigest({ messageId: String(message.messageId) })}`,
        input.userMessagePayloadDigest, input.userMessageOriginalObjectKey);
    }
    await append(input.event, input.source, input.sourceKey, input.payloadDigest, input.originalEventObjectKey);
    if (changed) {
      const work = (saved && await this.catchUp(task, agentName, saved)) ?? replayTaskLedger(task, agentName, await this.events.findByTaskId(input.organizationId, task.id));
      const view = head = work.head;
      const terminal = terminalTask(view.state);
      const projection: TaskRecord = {
        ...task, state: view.state, remoteContextId: view.contextId ?? task.remoteContextId,
        title: view.title ?? task.title, updatedAt: now, terminalAt: terminal ? task.terminalAt ?? now : null,
        projectionVersion: TASK_PROJECTOR_VERSION,
        remoteUpdatedAt: work.state.remoteUpdatedAt ? new Date(work.state.remoteUpdatedAt) : null,
      };
      await this.tasks.applyProjection(projection, work);
      if (this.links) await recordTaskLinks(this.links, projection, work.state.references, now);
      await enqueueTaskFreshness(this.outbox, input.organizationId, task.id, now);
      // Tell the responsible people when work needs them or ends; entering the same state again re-notifies, replays do not.
      const next = view.state.replace("TASK_STATE_", "");
      const NOTIFY: Record<string, { kind: "task.needs_input" | "task.finished" | "task.failed"; detail?: string }> = {
        INPUT_REQUIRED: { kind: "task.needs_input", detail: "input" }, AUTH_REQUIRED: { kind: "task.needs_input", detail: "auth" },
        COMPLETED: { kind: "task.finished" }, FAILED: { kind: "task.failed" },
      };
      if (task.kind === "task" && task.state !== view.state && NOTIFY[next] && !suppressFirstSight(input, task.state, next, projection.remoteUpdatedAt, now))
        await enqueueNotificationEvent(this.outbox, input.organizationId, { ...NOTIFY[next], taskId: task.id }, now);
    }
    return head;
  }

  /**
   * The row of a direct message, which has no remote task ID to be known by. Agents may number their messages in each conversation, so the
   * conversation is a part of what identifies one. A row that an older release stored without it is used again for the same conversation.
   * If nobody named one, each message that is answered begins its own, and the command says which that is: senders choose their message IDs too.
   */
  private async directId({ organizationId, agentId, tenant, userMessage, requestId }: TaskObservation, messageId: string, contextId: string): Promise<string> {
    const conversation = conversationKey(contextId);
    if (!conversation && userMessage) return stableId([agentId, tenant, messageId, conversation, requestId]);
    const older = await this.tasks.findById(organizationId, stableId([agentId, tenant, messageId]), false);
    return older && conversationKey(older.remoteContextId) === conversation ? older.id : stableId([agentId, tenant, messageId, conversation]);
  }

  /** Applies the ledger rows the saved state has not seen, normally just the new one. Undefined when only a full replay can. */
  private async catchUp(task: TaskRecord, agentName: string, work: ProjectionWork): Promise<ProjectionWork | undefined> {
    const rows = await this.events.readFeed(task.organizationId, task.id, work.state.sequence, CATCH_UP_LIMIT + 1);
    if (rows.length > CATCH_UP_LIMIT) return undefined;
    work.head = { ...work.head, agentName };
    try {
      for (const row of rows) {
        await this.tasks.loadProjectionRows(task, work, touchedKeys(work, row));
        applyTaskEvent(work, task, row);
      }
      return work;
    } catch (error) { if (error instanceof ReplayRequired) return undefined; throw error; }
  }
}
