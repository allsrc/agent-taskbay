import type { Clock } from "../ports/clock";
import type { A2AReconciliationGateway, DiscoveryPolicy, ReconciliationSink, ReconciliationUnitOfWork } from "../ports/reconciliation";
import { AGENT_LIMIT, DISCOVERED_HISTORY_PAGE, FIRST_SWEEP_LIMIT, SWEEP_LIMIT, judgeDiscovered, planSweep } from "./discover-tasks";
import { FINAL_READ_ATTEMPTS, ListTasksUnsupported, SYNC_LEASE_MS } from "../ports/reconciliation";
import { sameConversation } from "../../domain/conversation";
import { terminalTask } from "../../domain/task-state";
import type { JsonValue, SyncCursorRecord, TaskRecord } from "../../domain/persistence-model";
import { storedId } from "./storable-event";
import { eventSubject } from "./task-projection";

export function validateReconciledTask(event: JsonValue, task: TaskRecord) {
  const { kind, subject, remoteTaskId } = eventSubject(event);
  if (kind !== "task" || storedId(remoteTaskId) !== task.remoteTaskId ||
    subject.tenant !== undefined && subject.tenant !== task.tenant ||
    task.remoteContextId && !sameConversation(storedId(String(subject.contextId ?? "")), task.remoteContextId)) throw new Error("Unexpected reconciliation identity.");
  if (!subject.status || typeof subject.status !== "object" || !('state' in subject.status)) throw new Error("Invalid task snapshot.");
}

export class ReconciliationWorker {
  constructor(private readonly work: ReconciliationUnitOfWork, private readonly gateway: A2AReconciliationGateway,
    private readonly sink: ReconciliationSink, private readonly clock: Clock = { now: () => new Date() }, private readonly discovery?: DiscoveryPolicy) {}
  async runOne(owner: string, shutdown: AbortSignal, onClaim?: () => void): Promise<boolean> {
    const now = this.clock.now();
    const cursor = await this.work.run((ports) => ports.syncCursors.claim(owner, now, new Date(now.getTime() + SYNC_LEASE_MS)));
    if (!cursor) return false;
    onClaim?.();
    const controller = new AbortController();
    const signal = AbortSignal.any([shutdown, controller.signal]);
    let renewing = false;
    const heartbeat = setInterval(() => {
      if (renewing) return;
      renewing = true;
      const time = this.clock.now();
      void this.work.run((ports) => ports.syncCursors.renew(cursor, time, new Date(time.getTime() + SYNC_LEASE_MS)))
        .then((owned) => { if (!owned) controller.abort(); }, () => controller.abort()).finally(() => { renewing = false; });
    }, SYNC_LEASE_MS / 3);
    heartbeat.unref?.();
    try {
      const agent = await this.work.run((ports) => ports.agents.findById(cursor.organizationId, cursor.agentId));
      if (!agent?.enabled) { await this.finish(cursor, "stopped", "Agent is unavailable or disabled."); return true; }
      const tasks = await this.work.run((ports) => ports.syncCursors.knownTasks(cursor));
      if (cursor.taskId) {
        const task = tasks.find((task) => task.id === cursor.taskId);
        if (!task?.remoteTaskId) { await this.finish(cursor, "stopped", null); return true; }
        const readAt = this.clock.now();
        const event = await this.gateway.get(agent, task, signal);
        if (signal.aborted) throw new Error("Read aborted.");
        validateReconciledTask(event, task);
        const final = terminalTask(task.state);
        // An agent that does not yet report the finished state cannot be authoritative about the finished content.
        if (final && (event as { task: { status: { state?: unknown } } }).task.status.state !== task.state) throw new Error("Final read is behind.");
        const applied = await this.sink.ingest(cursor, task, event, readAt);
        if (final && !applied) throw new Error("Final read lost to a concurrent update.");
        // What was learned is as old as the start of the read, and from a read that was thrown away nothing was.
        await this.finish(cursor, final ? "stopped" : "pending", null, 15_000, "", applied ? readAt : cursor.lastSyncedAt);
      } else {
        const auto = this.discovery?.mode(agent) === "auto" && !agent.taskDiscoveryPausedReason;
        const now = this.clock.now();
        // A sweep spans pages. Its filter and its progress are kept on the cursor so another worker can take it over.
        const starting = cursor.pageToken === "";
        const plan = !auto ? { full: false, after: null } : starting ? planSweep(cursor, now) : { full: cursor.sweepAfter == null, after: cursor.sweepAfter ?? null };
        const page = await this.gateway.list(agent, cursor, signal, auto ? { statusTimestampAfter: plan.after, historyLength: DISCOVERED_HISTORY_PAGE } : undefined);
        if (signal.aborted) throw new Error("Read aborted.");
        if (auto && page.tenant !== undefined && page.tenant !== cursor.tenant)
          await this.work.run((ports) => ports.syncCursors.startDiscovery(cursor.organizationId, cursor.agentId, [page.tenant!], now, false));
        if (page.nextPageToken.length > 4096 || page.nextPageToken && page.nextPageToken === cursor.pageToken || page.tasks.length > 100)
          throw new Error("Invalid pagination.");
        // Validate the entire known page before ingesting any of it.
        const known = new Map(tasks.map((task) => [task.remoteTaskId, task]));
        const observations = page.tasks.flatMap((event) => {
          const task = known.get(eventSubject(event).remoteTaskId);
          if (!task) return [];
          validateReconciledTask(event, task);
          return [{ task, event }];
        });
        for (const { task, event } of observations) {
          if (signal.aborted) throw new Error("Read aborted.");
          await this.sink.ingest(cursor, task, event, now);
        }
        let found = starting ? 0 : cursor.sweepFound ?? 0;
        let foundHere = 0;
        // A legacy empty-tenant cursor may resolve to a named default. It refreshes its existing records only;
        // the canonical named cursor owns new discovery, avoiding duplicate identities for the same remote task.
        if (auto && this.sink.discover && (page.tenant === undefined || page.tenant === cursor.tenant)) {
          // Anything Taskbay already stores, finished or not, is not new.
          const ids = page.tasks.map((event) => eventSubject(event).remoteTaskId).filter((id): id is string => Boolean(id));
          const stored = new Set((await this.work.run((ports) => ports.tasks.findManyByRemoteIds({ organizationId: cursor.organizationId, agentId: cursor.agentId, tenant: cursor.tenant, remoteTaskIds: ids }))).map((task) => task.remoteTaskId));
          let total = await this.work.run((ports) => ports.tasks.countDiscovered(cursor.organizationId, cursor.agentId));
          const sweepLimit = cursor.lastFullSweepAt ? SWEEP_LIMIT : FIRST_SWEEP_LIMIT;
          for (const event of page.tasks) {
            const id = eventSubject(event).remoteTaskId;
            if (!id || stored.has(id)) continue;
            if (signal.aborted) throw new Error("Read aborted.");
            const verdict = judgeDiscovered(event, { tenant: cursor.tenant, now, historyDays: agent.taskDiscoveryHistoryDays ?? 7, sweepFound: found, sweepLimit, total });
            if (!verdict.store) {
              if (verdict.reason === "agent_limit") { await this.sink.pause?.(cursor, `Reached the limit of ${AGENT_LIMIT.toLocaleString("en-US")} discovered tasks.`); break; }
              continue;
            }
            if (await this.sink.discover(cursor, event)) { found++; foundHere++; total++; stored.add(id); }
          }
          if (foundHere) await this.sink.report?.(cursor, foundHere);
        }
        const done = !page.nextPageToken;
        await this.finish(cursor, "pending", null, page.nextPageToken ? 0 : 60_000, page.nextPageToken,
          // The next incremental read starts from where this sweep began, so tasks that changed while it ran are not missed.
          auto && done ? cursor.sweepStartedAt ?? now : now,
          auto ? { sweepStartedAt: done ? null : starting ? now : cursor.sweepStartedAt ?? now, sweepFound: done ? 0 : found, sweepAfter: done ? null : plan.after,
            ...(done && plan.full ? { lastFullSweepAt: now } : {}) } : undefined);
      }
    } catch (error) {
      const unsupported = !cursor.taskId && error instanceof ListTasksUnsupported;
      // Neither error strings nor remote results enter operational state.
      if (cursor.taskId && cursor.finalReadRequestedAt && cursor.attempts >= FINAL_READ_ATTEMPTS && !shutdown.aborted)
        await this.finish(cursor, "stopped", "Final task read unavailable; artifact content may be incomplete.", 0, "");
      else await this.finish(cursor, unsupported ? "unsupported" : "pending",
        shutdown.aborted ? null : unsupported ? "Agent does not support task listing; GetTask polling remains active." : "Task reconciliation unavailable; read retry scheduled.",
        shutdown.aborted ? 0 : Math.min(60_000, 1000 * 2 ** Math.min(cursor.attempts - 1, 6)), "");
    } finally { clearInterval(heartbeat); controller.abort(); }
    return true;
  }
  private finish(cursor: SyncCursorRecord, status: SyncCursorRecord["status"], lastError: string | null, delay = 0,
    pageToken = cursor.pageToken, lastSyncedAt = cursor.lastSyncedAt, sweep?: Partial<Pick<SyncCursorRecord, "lastFullSweepAt" | "sweepStartedAt" | "sweepFound" | "sweepAfter">>) {
    const now = this.clock.now();
    return this.work.run((ports) => ports.syncCursors.finish(cursor, now, {
      status, lastError, pageToken, lastSyncedAt, availableAt: new Date(now.getTime() + delay), ...sweep,
    }));
  }
}
