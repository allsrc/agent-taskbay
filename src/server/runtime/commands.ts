import { randomUUID } from "node:crypto";
import type { MikroORM } from "@mikro-orm/core";
import { SdkCommandGateway } from "../adapters/a2a/command-gateway";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { withJobEntityManager, withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { systemActor, type PersonActor } from "../application/ports/actor";
import type { ArtifactStore } from "../application/ports/artifact-store";
import type { A2ACommandGateway, CommandUnitOfWork } from "../application/ports/command-dispatch";
import { AcceptCommandService, parseCommandRequest } from "../application/services/accept-command";
import { commandOutcome, findCommand } from "../application/services/command-query";
import { CommandDispatcher } from "../application/services/dispatch-command";
import { eventDigest } from "../application/services/event-identity";
import { tenantToStoreUnder } from "../application/services/stored-task";
import { CommandError } from "../application/services/task-command";
import { eventSubject } from "../application/services/task-projection";
import { accessFor } from "./access";
import { lookAgain } from "./agent-approvals";
import { agentCredentials } from "./agent-credentials";
import { cardKeeper } from "./agent-discovery";
import { selfReviewAllowed } from "./approval-policy";
import { understoodExtensions } from "./agent-extensions";
import { artifactStore } from "./artifact-store";
import { commandsPerAgent } from "./command-limits";
import { eligibleMembers } from "./reviewers";
import { sharedPorts } from "./shared-ports";
import { createTaskObserver } from "./task-persistence";

export function compatibilityCommandKey(agentId: string, tenant = "", messageId?: string) {
  return messageId ? `message:${eventDigest({ agentId, tenant, messageId })}` : randomUUID();
}

/** Records what a person asked an agent to do. A worker sends it. */
export async function acceptCommand(actor: PersonActor, agentId: string, body: unknown, idempotencyKey: string, options: { orm?: MikroORM; store?: ArtifactStore } = {}) {
  const request = parseCommandRequest(agentId, body);
  const service = new AcceptCommandService({ store: options.store ?? artifactStore, understoodExtensions: understoodExtensions(), selfReview: selfReviewAllowed() });
  return withRequestEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    return service.acceptWithin({ ...createPersistenceRepositories(transaction, access), access, audit: new DatabaseAuditLog(transaction), gate: new DatabaseApprovalGate(transaction),
      operators: (organizationId, target) => eligibleMembers(transaction, organizationId, target, "operate") }, request, idempotencyKey);
  }), options.orm);
}

/** Access is loaded on every call, so someone who waits for a command stops seeing it when they lose access. */
export async function readCommand(actor: PersonActor, id: string, orm?: MikroORM) {
  return withRequestEntityManager(async (em) => findCommand(await accessFor(em, actor), createPersistenceRepositories(em).commands, id), orm);
}

export async function waitForCommand(actor: PersonActor, id: string, signal?: AbortSignal, orm?: MikroORM) {
  const deadline = Date.now() + 50_000;
  while (!signal?.aborted && Date.now() < deadline) {
    const command = await readCommand(actor, id, orm);
    if (!command) throw new CommandError("Command not found.", 404);
    const done = commandOutcome(command);
    if (done) return done;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new CommandError(`Command accepted; waiting stopped. Query /api/commands/${id} for its outcome before submitting again.`, 504);
}

export function createCommandDispatcher(options: { orm?: MikroORM; store?: ArtifactStore; gateway?: A2ACommandGateway; owner?: string; perAgent?: number } = {}) {
  const owner = options.owner ?? randomUUID();
  const work: CommandUnitOfWork = { run: (callback) => withJobEntityManager((em) =>
    em.transactional(async (transaction) => {
      const access = await accessFor(transaction, systemActor("command-dispatch"));
      const { membershipOfUser } = sharedPorts(transaction, access);
      return callback({ ...createPersistenceRepositories(transaction, access), gate: new DatabaseApprovalGate(transaction), audit: new DatabaseAuditLog(transaction),
        mayOperate: async (organizationId, userId, target) => {
          const membershipId = await membershipOfUser(organizationId, userId);
          return membershipId !== undefined && (await eligibleMembers(transaction, organizationId, target, "operate", [membershipId])).length > 0;
        },
        lookAgain: (organizationId, taskId) => lookAgain(transaction, access, organizationId, taskId, options.store) });
    }), options.orm) };
  return new CommandDispatcher(work, options.gateway ?? new SdkCommandGateway(agentCredentials(options.orm), cardKeeper(options.orm)), options.store ?? artifactStore, {
    commit: async (message, command, event, userMessage) => {
      // The first send may precede any stored card. The gateway reports the default it actually used for new work.
      const effectiveTenant = !command.tenant && userMessage && !((userMessage as { taskId?: unknown }).taskId) &&
        typeof (event as { tenant?: unknown }).tenant === "string" ? (event as { tenant: string }).tenant : command.tenant;
      await createTaskObserver({ organizationId: command.organizationId, agentId: command.agentId, tenant: effectiveTenant, sessionId: command.id,
        requestId: command.id, source: "command_response", userMessage, skillId: command.skillId, sentAt: command.dispatchedAt }, { orm: options.orm, store: options.store,
        // Callers choose the tenant, and one that means nothing to the agent must not give its task a second row, with approvals of its own.
        tenantOf: async (answer, transaction) => {
          const { subject, remoteTaskId } = eventSubject(answer);
          if (!remoteTaskId) return effectiveTenant;
          const ports = createPersistenceRepositories(transaction, await accessFor(transaction, systemActor("command-dispatch")));
          return tenantToStoreUnder(ports, { organizationId: command.organizationId, agentId: command.agentId, tenant: effectiveTenant, remoteTaskId }, String(subject.contextId ?? ""));
        },
        onObserved: async (view, safeEvent, transaction) => {
          const access = await accessFor(transaction, systemActor("command-dispatch"));
          const ports = createPersistenceRepositories(transaction, access);
          // A message stays with the task it named, even when a direct message or another task answered it.
          const named = (userMessage as { taskId?: string } | undefined)?.taskId;
          const taskId = command.taskId ?? (named ? undefined : view.localId);
          const now = new Date();
          if (!await ports.outbox.finish(message.id, command.organizationId, owner, now,
            { status: "processed", processedAt: now, availableAt: now, lastError: null })) throw new Error("Dispatch lease lost before completion.");
          await ports.commands.update(command.organizationId, command.id, { status: "succeeded", lastError: null, updatedAt: now,
            resultJson: { event: safeEvent, localId: view.localId, taskId: view.taskId, tenant: view.tenant },
            ...(taskId ? { taskId } : {}) });
          if (taskId && taskId !== view.localId) await lookAgain(transaction, access, command.organizationId, taskId, options.store);
        },
      })(event);
    },
  }, owner, undefined, options.perAgent ?? commandsPerAgent());
}
