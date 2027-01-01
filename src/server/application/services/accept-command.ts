import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decodeBinary } from "../../domain/binary";
import { conversationKey, sameConversation } from "../../domain/conversation";
import type { JsonValue, TaskCommandRecord, TaskRecord } from "../../domain/persistence-model";
import { terminalTask } from "../../domain/task-state";
import { unsupportedRequiredExtensionUris } from "../../../shared/extensions/negotiation";
import { SKILL_ROUTING_EXTENSION } from "../../../shared/extensions/uris";
import { MAX_ID_LENGTH, notStorable } from "../../../shared/storable";
import type { PersonAccess } from "../ports/access";
import type { ApprovalGate } from "../ports/approval-gate";
import type { ArtifactStore } from "../ports/artifact-store";
import type { AuditLog } from "../ports/audit-log";
import type { Clock } from "../ports/clock";
import type { ObjectCatalog } from "../ports/object-catalog";
import type { AgentRepository, OutboxRepository, TaskCommandRepository, TaskRepository } from "../ports/persistence";
import { blockText, sendBlock, sendTarget } from "./approval-gate";
import { authorize } from "./authorization";
import { eventDigest } from "./event-identity";
import { inlineBinary } from "./protocol-archive";
import { findNamedTask } from "./stored-task";
import { COMMAND_TOPIC, CommandError } from "./task-command";

/** The marks of a real approval (D16). Only `DecisionService` sets them, on a text that someone approved. */
const APPROVAL_MARKS = ["approval", "decision"];
/** How the message ID of an approved text starts. */
export const DELIVERY_ID_PREFIX = "decision-";
const configSchema = z.object({ returnImmediately: z.boolean().optional(), historyLength: z.number().int().nonnegative().optional(),
  acceptedOutputModes: z.array(z.string()).optional(), referenceTaskIds: z.array(z.string()).optional(), extensions: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(), requestMetadata: z.record(z.string(), z.unknown()).optional() }).strict();
export const commandInputSchema = z.object({ action: z.enum(["send", "cancelTask"]).default("send"),
  skillId: z.string().min(1).max(255).optional(),
  tenant: z.string().max(255).default(""), messageId: z.string().min(1).max(255).optional(),
  text: z.string().optional(), parts: z.array(z.record(z.string(), z.unknown())).optional(),
  taskId: z.string().min(1).max(MAX_ID_LENGTH).optional(), contextId: z.string().max(MAX_ID_LENGTH, `A conversation ID has at most ${MAX_ID_LENGTH} characters.`).optional(), config: configSchema.optional(),
}).strict().superRefine((input, ctx) => {
  if (input.action === "send" && !input.text?.trim() && !input.parts?.length) ctx.addIssue({ code: "custom", message: "A message needs at least one content part." });
  if (input.action === "cancelTask" && !input.taskId) ctx.addIssue({ code: "custom", message: "taskId is required for cancellation." });
  for (const field of ["metadata", "requestMetadata"] as const) for (const key of APPROVAL_MARKS)
    if (input.config?.[field] && Object.hasOwn(input.config[field], key)) ctx.addIssue({ code: "custom", message: `config.${field}.${key} is reserved for approvals decided in Taskbay.` });
});

/** What a person asked an agent to do. `taskId` and `contextId` are the agent's own IDs. */
export type CommandRequest = z.output<typeof commandInputSchema> & { agentId: string };

export function parseCommandRequest(agentId: string, body: unknown): CommandRequest {
  const parsed = commandInputSchema.safeParse(body);
  if (!parsed.success) throw new CommandError(parsed.error.issues.map((issue) => issue.message).join("; "), 400);
  return { ...parsed.data, agentId };
}

/** The person is `access.actor`; there is no second argument that could disagree. */
export interface AcceptCommandPorts {
  access: PersonAccess;
  agents: AgentRepository;
  tasks: Pick<TaskRepository, "findById" | "findByRemoteIdentity" | "findManyByRemoteIds" | "findUnderOtherTenant">;
  commands: TaskCommandRepository;
  outbox: OutboxRepository;
  objects: ObjectCatalog;
  audit: AuditLog;
  gate: ApprovalGate;
}

/** The parameters stored for the agent. The same request and skill always give the same ones, so a repeated key can be compared. */
function commandParams(request: CommandRequest, skillId: string | null): Record<string, JsonValue> {
  const { text, parts, taskId, contextId, messageId, config } = request;
  // Initial sends return a snapshot; the worker observes open tasks independently.
  const params = JSON.parse(JSON.stringify({ text, parts, taskId, contextId, messageId, returnImmediately: true, ...config })) as Record<string, JsonValue>;
  const metadata = params.metadata as Record<string, JsonValue> | undefined;
  const requestMetadata = params.requestMetadata as Record<string, JsonValue> | undefined;
  // Scope-bearing routing metadata is constructed by the server, never accepted from callers.
  if (metadata) delete metadata[SKILL_ROUTING_EXTENSION];
  if (requestMetadata) delete requestMetadata[SKILL_ROUTING_EXTENSION];
  if (skillId === null) return params;
  return { ...params, skillId, extensions: [...new Set([...(params.extensions as string[] | undefined ?? []), SKILL_ROUTING_EXTENSION])],
    requestMetadata: { ...requestMetadata, [SKILL_ROUTING_EXTENSION]: { skillId } } };
}

const payloadDigest = ({ agentId, tenant, action }: CommandRequest, params: Record<string, JsonValue>) => eventDigest({ agentId, tenant, action, params });

/**
 * Sends within one conversation (or to one task without a context) are delivered in order. A send that starts a new
 * conversation depends on nothing, and a cancel must never wait behind a send that may be blocked on the agent.
 */
function orderingKey({ agentId, action, contextId }: CommandRequest, task: TaskRecord | undefined) {
  if (action !== "send") return null;
  const scope = conversationKey(task?.remoteContextId) || conversationKey(contextId) || task?.remoteTaskId;
  return scope ? `${agentId}:${eventDigest({ scope })}` : null;
}

/** The one way in for work a person sends to an agent: from the console, over HTTP, through AG-UI, or as an approved text. */
export class AcceptCommandService {
  /** `selfReview`: people may review and answer work they had a part in. Left out, they may not. */
  constructor(private readonly options: { store: ArtifactStore; understoodExtensions: readonly string[]; selfReview?: boolean; clock?: Clock }) {}

  /**
   * Checks the request and records the command, its outbox row and its audit fact. Runs in the caller's transaction.
   * `delivery` is set only by `DecisionService`, for an approved text, which no open approval holds back here.
   */
  async acceptWithin(ports: AcceptCommandPorts, request: CommandRequest, idempotencyKey: string, delivery?: { requestId: string }): Promise<TaskCommandRecord> {
    if (!idempotencyKey || idempotencyKey.length > 255) throw new CommandError("An idempotency key of 1–255 characters is required.", 400);
    const { access } = ports;
    const { organizationId, userId } = access.actor;
    const { agentId, tenant, action } = request;
    authorize(access.actor, "operate");
    // An answer that cannot be stored beside its message would be lost, and with it whatever the agent asked.
    const reason = notStorable({ ...request, idempotencyKey }) ?? (request.parts?.some((part) => { const raw = inlineBinary(part); return raw !== undefined && !decodeBinary(raw); })
      ? "A file in this message is not valid base64." : undefined);
    if (reason) throw new CommandError(reason, 400, "not_storable");
    // An accepted key stays accepted, whatever became of the task or the agent since.
    const accepted = await ports.commands.findByIdempotencyKey(organizationId, idempotencyKey);
    if (accepted) return this.repeated(access, request, accepted);

    if (!delivery && request.messageId?.startsWith(DELIVERY_ID_PREFIX))
      throw new CommandError(`A message ID may not start with "${DELIVERY_ID_PREFIX}": that marks a text that was approved in Taskbay.`, 400, "message_id_reserved");

    const agent = await ports.agents.findById(organizationId, agentId);
    if (!agent?.enabled) throw new CommandError("Unknown agent.", 404);
    const named = (remoteTaskId: string) => findNamedTask(ports, { organizationId, agentId, tenant, remoteTaskId });
    const task = request.taskId ? await named(request.taskId) : undefined;
    if (request.taskId && !task) throw new CommandError("Task not found.", 404);
    const skillId = (task ? task.skillId : request.skillId) ?? null;
    access.require(agentId, "operate", skillId);
    if (task) {
      if (request.skillId && request.skillId !== task.skillId) throw new CommandError("Task skill cannot be changed.", 403);
      if (request.contextId && !sameConversation(request.contextId, task.remoteContextId)) throw new CommandError("Task context mismatch.", 403);
      // A2A terminal states are final, so the stored state cannot be stale in a way that matters: a finished task is never continued or canceled.
      if (terminalTask(task.state)) throw new CommandError("This task is finished. Start a new task in the same conversation.", 409, "task_terminal");
    } else if (request.contextId && !access.allows(agentId, "operate")) throw new CommandError("A skill-scoped send must start a new context.", 403);
    for (const remoteTaskId of request.config?.referenceTaskIds ?? []) {
      if (!await named(remoteTaskId)) throw new CommandError("Referenced task not found.", 404);
    }
    const card = (await ports.agents.findLatestCardSnapshot(agentId))?.normalizedCardJson as
      { skills?: Array<{ id?: string }>; capabilities?: { extensions?: Array<{ uri?: string }> } } | undefined;
    // A card can require an extension Taskbay cannot honor. Sending is blocked unless an administrator allowed it (audited).
    if (action === "send" && !agent.extensionOverride) {
      const missing = unsupportedRequiredExtensionUris(card, this.options.understoodExtensions);
      if (missing.length) throw new CommandError("This agent requires an extension Agent Taskbay does not support, so sending is blocked.", 409, "extension_required", { extensions: missing });
    }
    if (skillId !== null && (!card?.skills?.some((skill) => skill.id === skillId) ||
      !card.capabilities?.extensions?.some((extension) => extension.uri === SKILL_ROUTING_EXTENSION)))
      throw new CommandError("This agent does not support bounded skill routing.", 403);

    const now = this.options.clock?.now() ?? new Date();
    const params = commandParams(request, skillId);
    if (action === "send" && !delivery) {
      const block = await sendBlock(ports, this.options.selfReview ?? false, agentId, sendTarget(params), now);
      if (block) throw new CommandError(blockText(block), 409, block.kind, { ...block });
      if (request.messageId) {
        const sent = await ports.commands.lockMessageId(organizationId, agentId, request.messageId);
        // The same request, accepted a moment ago. Its message may be stored by now, and that one is not another message.
        const same = sent.find(({ command }) => command.idempotencyKey === idempotencyKey);
        if (same) return this.repeated(access, request, same.command);
        if (await this.taken(ports, request, sent, task))
          throw new CommandError("This conversation already has a message with this ID, or one is on its way to the agent. Send this one with a new message ID.", 409, "message_id_used");
      }
    }
    const messageId = request.messageId ?? randomUUID();
    const bytes = Buffer.from(JSON.stringify({ ...params, tenant, messageId }));
    const stored = await this.options.store.put(organizationId, bytes);
    const { command, created } = await ports.commands.getOrCreate({ id: randomUUID(), organizationId, agentId, tenant, skillId, action, idempotencyKey, messageId,
      payloadDigest: payloadDigest(request, params), payloadObjectKey: stored.objectKey, status: "pending", resultJson: null, lastError: null,
      actorUserId: userId, taskId: task?.id ?? null, createdAt: now, updatedAt: now });
    // The same key was accepted at the same moment by another request.
    if (!created) return this.repeated(access, request, command);
    await ports.objects.claim(organizationId, [{ use: "command_payload", ownerId: command.id, digest: stored.digest, bytes }], this.options.store);
    // Until the message is answered, nothing else in the database says which conversation it named.
    const conversation = task ? "" : conversationKey(request.contextId);
    await ports.outbox.enqueue({ id: randomUUID(), organizationId, topic: COMMAND_TOPIC, aggregateType: "TaskCommand", aggregateId: command.id,
      orderingKey: orderingKey(request, task), payloadJson: { commandId: command.id, ...(conversation ? { conversation } : {}), ...(!delivery && !this.options.selfReview ? { separateDuties: true } : {}) }, availableAt: now, attempts: 0, status: "pending", leaseOwner: null,
      leaseUntil: null, lastError: null, createdAt: now, processedAt: null });
    await ports.audit.append(organizationId, access.actor, { action: action === "send" ? "task.send.accepted" : "task.cancel.accepted", targetId: command.id,
      eventKey: `command:${command.id}`, agentId, taskId: command.taskId, ...(delivery ? { data: { approvalRequestId: delivery.requestId } } : {}) });
    return command;
  }

  /**
   * Whether the conversation already has a message with this ID, whoever wrote it, or a command is bringing one there. A message is recognized
   * by its ID, so a second one would take the place of the first in the record, or hide who sent it. Agents and clients may number their
   * messages, so the ID may be used again in a conversation that is known to be another one. A message without a conversation starts one.
   */
  private async taken(ports: AcceptCommandPorts, { agentId, messageId, contextId }: CommandRequest, sent: Awaited<ReturnType<TaskCommandRepository["lockMessageId"]>>, task: TaskRecord | undefined) {
    const { organizationId } = ports.access.actor;
    const target = (task ? task.remoteContextId : contextId) || null;
    if (await ports.commands.messageStored(organizationId, agentId, messageId!, { taskId: task?.id ?? null, contextId: target })) return true;
    for (const { command, contextIds } of sent) {
      const known = contextIds.length ? contextIds : await this.namedContext(command);
      const elsewhere = known.length > 0 && (target ? !known.some((contextId) => sameConversation(contextId, target)) : !task);
      if (!elsewhere) return true;
    }
    return false;
  }

  /** The conversation a message named, from the message itself: until it is answered nothing else says so. */
  private async namedContext(command: TaskCommandRecord): Promise<string[]> {
    const [organizationId, digest] = command.payloadObjectKey.split("/");
    const bytes = await this.options.store.get(organizationId, digest);
    const { contextId } = sendTarget(bytes ? JSON.parse(Buffer.from(bytes).toString()) as Record<string, JsonValue> : {});
    return contextId ? [contextId] : [];
  }

  /** A repeated key answers with the first command, for someone who may still operate what it addressed and asks for the same thing. */
  private repeated(access: PersonAccess, request: CommandRequest, command: TaskCommandRecord) {
    const stored = command.skillId ?? null;
    access.require(command.agentId, "operate", stored);
    // A message to a task takes the task's skill; any other message has only the skill it names.
    const skillId = request.skillId ?? (request.taskId ? stored : null);
    if (skillId !== stored || payloadDigest(request, commandParams(request, stored)) !== command.payloadDigest)
      throw new CommandError("This idempotency key already belongs to different command content.", 409, "idempotency_key_used");
    return command;
  }
}
