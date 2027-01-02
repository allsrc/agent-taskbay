import type { AgentRecord, JsonValue, OutboxMessageRecord, TaskCommandRecord } from "../../domain/persistence-model";
import type { ApprovalGate, Delivery } from "./approval-gate";
import type { AuditLog } from "./audit-log";
import type { AgentRepository, TaskCommandRepository, OutboxRepository, TaskEventRepository, TaskRepository } from "./persistence";

/** The queue of messages on their way to an agent. */
export const COMMAND_TOPIC = "a2a.command.dispatch";

export interface CommandPorts {
  agents: AgentRepository; commands: TaskCommandRepository; outbox: OutboxRepository; tasks: TaskRepository; taskEvents: TaskEventRepository; gate: ApprovalGate; audit: AuditLog;
  /** Whether this person may operate the agent (or skill) now. */
  mayOperate(organizationId: string, userId: string, target: { agentId: string; skillId: string | null }): Promise<boolean>;
  /** Opens the approval that the agent asks for on this task, if it is a new request now that a message for the task is settled. */
  lookAgain(organizationId: string, taskId: string): Promise<void>;
}
export interface CommandUnitOfWork { run<T>(work: (ports: CommandPorts) => Promise<T>): Promise<T> }
export interface A2ACommandGateway {
  /** Runs `beforeSend` when everything else is ready. If that fails nothing is sent, and its `HeldMessage` is let through. */
  dispatch(agent: AgentRecord, command: TaskCommandRecord, params: Record<string, JsonValue>, beforeSend?: () => Promise<void>): Promise<JsonValue>;
}
export interface CommandResponseSink {
  /** Response ingestion and fenced command/outbox success share one transaction. */
  commit(message: OutboxMessageRecord, command: TaskCommandRecord, event: JsonValue, userMessage?: JsonValue): Promise<void>;
}
export class SafeDispatchRetry extends Error {}
export class PermanentDispatchFailure extends Error {}
/** Why Taskbay kept back a message it had accepted. */
export const HELD_KINDS = ["approval_open", "approval_unknown", "sender_not_permitted"] as const;
export type HeldKind = (typeof HELD_KINDS)[number];
/** The message must not go out any more. The text is shown to its sender. */
export class HeldMessage extends Error {
  /** `delivery` when it was an approved text: its reviewer is told. */
  constructor(readonly kind: HeldKind, message: string, readonly delivery?: Delivery) { super(message); }
}
