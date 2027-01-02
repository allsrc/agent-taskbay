import type { JsonValue, TaskCommandRecord } from "../../domain/persistence-model";
import type { PersonAccess } from "../ports/access";
import type { TaskCommandRepository } from "../ports/persistence";
import { heldBehindLost } from "./approval-gate";
import { CommandError } from "./task-command";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The command, if this person may read the agent and skill it addressed. */
export async function findCommand(access: PersonAccess, commands: Pick<TaskCommandRepository, "findById">, id: string) {
  const command = UUID.test(id) ? await commands.findById(access.actor.organizationId, id) : undefined;
  return command && access.allows(command.agentId, "read", command.skillId ?? null) ? command : undefined;
}

/** The command once it succeeded, undefined while it is still under way. Any other end is thrown. */
export function commandOutcome(command: TaskCommandRecord) {
  if (command.status === "succeeded") return command;
  if (command.status === "rejected") {
    // What helps the sender of a message that was held depends on the message before it. Only the stored words say which it was.
    const details = command.errorKind === "approval_unknown" ? { readAgain: command.lastError === heldBehindLost({ readAgain: true }) } : undefined;
    throw new CommandError(command.lastError ?? "Command failed.", 409, command.errorKind ?? undefined, details);
  }
  if (command.status === "uncertain" || command.status === "failed")
    throw new CommandError(command.lastError ?? "Command failed.", 409, command.status === "uncertain" ? "uncertain" : "dispatch_failed");
  return undefined;
}

export function commandView(command: TaskCommandRecord) {
  return { id: command.id, agentId: command.agentId, tenant: command.tenant, action: command.action,
    messageId: command.messageId, status: command.status, result: command.resultJson, error: command.lastError, errorKind: command.errorKind ?? null,
    createdAt: command.createdAt.toISOString(), updatedAt: command.updatedAt.toISOString() };
}

export function legacyCommandResponse(command: TaskCommandRecord) {
  const result = command.resultJson as { event: Record<string, JsonValue>; localId: string };
  return { result: result.event.task ?? result.event.message, localId: result.localId, commandId: command.id,
    sessionId: command.id, requestId: command.id, telemetry: [] };
}
