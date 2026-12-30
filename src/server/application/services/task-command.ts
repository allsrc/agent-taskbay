import { randomUUID } from "node:crypto";
import type { JsonValue } from "../../domain/persistence-model";
import type { AgentRepository, TaskCommandRepository, OutboxRepository } from "../ports/persistence";
import type { ArtifactStore } from "../ports/artifact-store";
import type { ObjectCatalog } from "../ports/object-catalog";
import type { Clock } from "../ports/clock";
import { eventDigest } from "./observe-task";

export const COMMAND_TOPIC = "a2a.command.dispatch";
export class CommandError extends Error {
  /** `kind` tells a client why: an A2A refusal kind, `uncertain`, or a Taskbay code such as `task_terminal`. Never agent text. */
  constructor(message: string, public readonly status: number, public readonly kind?: string, public readonly details?: Record<string, unknown>) { super(message); }
}
export interface CommandIntent {
  skillId?: string | null;
  organizationId: string;
  agentId: string;
  tenant: string;
  action: "send" | "cancelTask";
  idempotencyKey: string;
  params: Record<string, JsonValue>;
  /** Sends sharing a key reach the agent one at a time, in the order they were accepted. */
  orderingKey?: string | null;
}

export class TaskCommandService {
  constructor(private readonly agents: AgentRepository, private readonly commands: TaskCommandRepository,
    private readonly outbox: OutboxRepository, private readonly objects: ObjectCatalog, private readonly store: ArtifactStore,
    private readonly clock: Clock = { now: () => new Date() }) {}

  /** Caller supplies a transaction for command intent and its outbox row. */
  async accept(input: CommandIntent) {
    if (!input.idempotencyKey || input.idempotencyKey.length > 255) throw new CommandError("An idempotency key of 1–255 characters is required.", 400);
    const agent = await this.agents.findById(input.organizationId, input.agentId);
    if (!agent?.enabled) throw new CommandError("Unknown or disabled agent.", 404);
    const now = this.clock.now();
    const messageId = typeof input.params.messageId === "string" && input.params.messageId ? input.params.messageId : randomUUID();
    const payloadDigest = eventDigest({ agentId: input.agentId, tenant: input.tenant, action: input.action, params: input.params });
    const bytes = Buffer.from(JSON.stringify({ ...input.params, tenant: input.tenant, messageId }));
    const stored = await this.store.put(input.organizationId, bytes);
    const { command, created } = await this.commands.getOrCreate({
      id: randomUUID(), organizationId: input.organizationId, agentId: input.agentId,
      tenant: input.tenant, skillId: input.skillId ?? null, action: input.action, idempotencyKey: input.idempotencyKey, messageId,
      payloadDigest, payloadObjectKey: stored.objectKey, status: "pending", resultJson: null, lastError: null, createdAt: now, updatedAt: now,
    });
    if (command.payloadDigest !== payloadDigest) throw new CommandError("This idempotency key already belongs to different command content.", 409);
    if (!created) return command;
    await this.objects.claim(input.organizationId, [{ use: "command_payload", ownerId: command.id, digest: stored.digest, bytes }], this.store);
    await this.outbox.enqueue({
      id: randomUUID(), organizationId: input.organizationId, topic: COMMAND_TOPIC, aggregateType: "TaskCommand", aggregateId: command.id,
      orderingKey: input.orderingKey ?? null,
      payloadJson: { commandId: command.id }, availableAt: now, attempts: 0, status: "pending", leaseOwner: null,
      leaseUntil: null, lastError: null, createdAt: now, processedAt: null,
    });
    return command;
  }
}
