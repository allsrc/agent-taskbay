import type { Clock } from "../ports/clock";
import type { ArtifactStore } from "../ports/artifact-store";
import type { Delivery } from "../ports/approval-gate";
import type { CommandPorts, CommandUnitOfWork, A2ACommandGateway, CommandResponseSink } from "../ports/command-dispatch";
import { HeldMessage, SafeDispatchRetry, PermanentDispatchFailure } from "../ports/command-dispatch";
import { RemoteRejection } from "../ports/remote-errors";
import { systemActor } from "../ports/actor";
import type { JsonValue, OutboxMessageRecord, CommandStatus, TaskCommandRecord } from "../../domain/persistence-model";
import { heldBehindLost, loadEditBlocks, sendTarget } from "./approval-gate";
import { asksSomethingElse } from "./approved-question";
import { enqueueNotificationEvent } from "./notification-fanout";
import { findNamedTask } from "./stored-task";
import { COMMAND_TOPIC } from "./task-command";
import { object } from "./task-projection";

export const COMMAND_LEASE_MS = 60_000;
/** For the person who approved a text that does not answer what the agent asks now: it asked for another approval, or it asks another question. */
const NEWER_REQUEST = "Not sent: after this was approved, the agent asked for something else. Decide its newer request. If that one is closed already, request an approval for what the agent should be told.";
const OTHER_QUESTION = "Not sent: the agent now asks something else than what this text was written for. Read its question, then answer it in the chat or request an approval for the answer.";
/** For a reviewer who changed the text, where a message of theirs would be held as well. */
const CHANGED_TEXT = "Not sent: the reviewer changed this text, and since then other work that they had a part in asked for an approval in this conversation, or the answer to their last message there was lost. Ask someone else to answer the agent, or request an approval for what the agent should be told.";

export class CommandDispatcher {
  constructor(private readonly work: CommandUnitOfWork, private readonly gateway: A2ACommandGateway,
    private readonly store: ArtifactStore, private readonly sink: CommandResponseSink,
    private readonly owner: string, private readonly clock: Clock = { now: () => new Date() },
    private readonly perAgent?: number) {}

  async runOne(onClaim?: () => void): Promise<boolean> {
    const now = this.clock.now();
    const claim = await this.work.run((ports) => ports.outbox.claim(COMMAND_TOPIC, this.owner, now, new Date(now.getTime() + COMMAND_LEASE_MS), this.perAgent));
    if (!claim) return false;
    onClaim?.();
    const message = claim.message;
    const command = await this.work.run((ports) => ports.commands.findById(message.organizationId, message.aggregateId));
    if (!command) { await this.settle(message, "failed", "Command intent is missing."); return true; }
    if (claim.recovered) {
      await this.settle(message, "uncertain", "A previous dispatch lease expired. Remote outcome requires reconciliation.");
      return true;
    }
    const heartbeat = setInterval(() => {
      const time = this.clock.now();
      void this.work.run((ports) => ports.outbox.renew(message.id, message.organizationId, this.owner, time,
        new Date(time.getTime() + COMMAND_LEASE_MS))).catch(() => undefined);
    }, COMMAND_LEASE_MS / 3);
    heartbeat.unref?.();
    let handedOver = false;
    try {
      const agent = await this.work.run((ports) => ports.agents.findById(command.organizationId, command.agentId));
      if (!agent?.enabled) throw new PermanentDispatchFailure("Agent is disabled.");
      const [organizationId, digest] = command.payloadObjectKey.split("/");
      if (organizationId !== command.organizationId) throw new PermanentDispatchFailure("Invalid input archive scope.");
      const bytes = await this.store.get(organizationId, digest);
      if (!bytes) throw new PermanentDispatchFailure("Input archive is missing.");
      const params = JSON.parse(Buffer.from(bytes).toString()) as Record<string, JsonValue>;
      // Checked twice: here, so a message that is held costs the agent no request, and once more when the request is about to leave.
      const check = command.action === "send" ? () => this.check(command, params, object(message.payloadJson).separateDuties === true) : undefined;
      await check?.();
      await this.work.run(async (ports) => {
        const time = await this.keep(ports, message);
        command.taskId ??= await this.namedTask(ports, command, params);
        command.dispatchedAt = time;
        await ports.commands.update(command.organizationId, command.id, { status: "dispatching", resultJson: null, lastError: null, taskId: command.taskId, dispatchedAt: time, updatedAt: time });
      });
      handedOver = true;
      const event = await this.gateway.dispatch(agent, command, params, async () => { await this.work.run((ports) => this.keep(ports, message)); await check?.(); });
      const userMessage = command.action === "send" ? {
        messageId: command.messageId, role: "ROLE_USER", taskId: params.taskId ?? "", contextId: params.contextId ?? "",
        parts: typeof params.text === "string" && params.text.trim() ? [{ text: params.text }, ...(Array.isArray(params.parts) ? params.parts : [])] : params.parts ?? [],
        referenceTaskIds: params.referenceTaskIds ?? [], metadata: object(params.metadata),
      } as JsonValue : undefined;
      await this.sink.commit(message, command, event, userMessage);
    } catch (caught) {
      // Until the gateway has it nothing can have left, so whatever went wrong (a lost database, say) is safe to try again.
      const error = handedOver || caught instanceof HeldMessage || caught instanceof PermanentDispatchFailure ? caught : new SafeDispatchRetry("Preparation failed.");
      const failed = handedOver ? "Agent discovery failed before dispatch" : "Taskbay could not prepare the command for dispatch";
      if (error instanceof HeldMessage) {
        await this.settle(message, "rejected", error.message, 0, error.kind, { command, delivery: error.delivery });
      } else if (error instanceof RemoteRejection) {
        // The agent said it did not act. The command is settled and safe to resend with a new key; nothing is resent automatically.
        await this.settle(message, "rejected", error.message, 0, error.kind);
      } else if (error instanceof SafeDispatchRetry && message.attempts < 3) {
        await this.settle(message, "pending", `${failed}; retry scheduled.`, 1000 * 2 ** (message.attempts - 1));
      } else if (error instanceof PermanentDispatchFailure || error instanceof SafeDispatchRetry) {
        await this.settle(message, "failed", error instanceof SafeDispatchRetry ? `${failed} after three attempts.` : "Command could not dispatch: unavailable agent or input archive.");
      } else {
        await this.settle(message, "uncertain", "Remote outcome is uncertain. Automatic resend is disabled; check the task before submitting new work.");
      }
    } finally { clearInterval(heartbeat); }
    return true;
  }

  /** Extends the lease from now on. A worker that stood still may have lost it. Another one has then given the message up, so it must not leave any more. */
  private async keep({ outbox }: CommandPorts, { id, organizationId }: OutboxMessageRecord): Promise<Date> {
    const time = this.clock.now();
    if (!await outbox.renew(id, organizationId, this.owner, time, new Date(time.getTime() + COMMAND_LEASE_MS))) throw new Error("Lease lost.");
    return time;
  }

  /** The task that a message names, where the previous release accepted it and stored no link. Once it left, its answer can get lost, and then nothing else says whom it concerns. */
  private async namedTask(ports: CommandPorts, { organizationId, agentId, tenant }: TaskCommandRecord, { taskId }: Record<string, JsonValue>): Promise<string | null> {
    return typeof taskId === "string" && taskId ? (await findNamedTask(ports, { organizationId, agentId, tenant, remoteTaskId: taskId }))?.id ?? null : null;
  }

  /**
   * Holds back a message that must not go out any more: an approval in its conversation is open or changed since the message was
   * accepted, the answer to an earlier message of its sender was lost, or its sender lost access. The target is read from the message itself, so one that the previous release accepted is judged too.
   * `separateDuties` was settled when the message was accepted: a worker may not know whether people may review their own work here.
   */
  private async check(command: TaskCommandRecord, params: Record<string, JsonValue>, separateDuties: boolean) {
    const { organizationId, agentId } = command;
    await this.work.run(async (ports) => {
      const now = this.clock.now();
      const target = sendTarget(params);
      const delivery = await ports.gate.delivery(command.id);
      if (delivery) {
        // An approved text looks only at its own task, or two waiting tasks in one conversation would block each other for good.
        const own = { taskId: null, contextId: null, referenceTaskIds: target.taskId ? [target.taskId] : [] };
        // What the agent asked after this was approved is another question, also when somebody has closed it by now.
        const newer = await ports.gate.blocking(organizationId, agentId, own, now, command.createdAt);
        if (newer.some((request) => request.fromAgent || request.status === "pending" && request.expiresAt > now)) throw new HeldMessage("approval_open", NEWER_REQUEST, delivery);
        // So is a plain question that the author of the text did not see, whether it came before the approval or after.
        const question = await ports.gate.approvedQuestion(command.id);
        if (question && await asksSomethingElse(ports, organizationId, question)) throw new HeldMessage("approval_open", OTHER_QUESTION, delivery);
        // Nobody else has read what the reviewer changed, and it reaches the whole conversation. So it is held where a message of theirs would be.
        const block = question && separateDuties && delivery.editorUserId ? (await loadEditBlocks(ports.gate, organizationId, [question.taskId], delivery.editorUserId, now)).get(question.taskId) : undefined;
        if (block) throw new HeldMessage(block, CHANGED_TEXT, delivery);
        return; // The decision was valid when it was made, so it is carried out whatever became of the reviewer.
      }
      if ((await ports.gate.blocking(organizationId, agentId, target, now, command.createdAt)).length)
        throw new HeldMessage("approval_open", "Not sent: an approval opened in this conversation first.");
      const sender = command.actorUserId ?? await ports.gate.sender(command.id);
      const lost = separateDuties && sender ? await ports.gate.unconfirmed(organizationId, agentId, target, sender) : undefined;
      if (lost) throw new HeldMessage("approval_unknown", heldBehindLost(lost));
      if (sender && !await ports.mayOperate(organizationId, sender, { agentId, skillId: command.skillId ?? null }))
        throw new HeldMessage("sender_not_permitted", "Not sent: the sender no longer has access to this agent.");
    });
  }

  /** `held` when Taskbay itself kept the message back, which is recorded. */
  private async settle(message: OutboxMessageRecord, status: CommandStatus, lastError: string, delay = 0, errorKind: string | null = null, held?: { command: TaskCommandRecord; delivery?: Delivery }) {
    await this.work.run(async (ports) => {
      const now = this.clock.now();
      const finished = await ports.outbox.finish(message.id, message.organizationId, this.owner, now, {
        status: status === "pending" ? "pending" : "failed", availableAt: new Date(now.getTime() + delay), lastError, processedAt: null,
      });
      if (!finished) return;
      await ports.commands.update(message.organizationId, message.aggregateId, { status, resultJson: null, lastError, errorKind, updatedAt: now });
      if (status === "pending") return;
      const command = held?.command ?? await ports.commands.findById(message.organizationId, message.aggregateId);
      if (held) await ports.audit.append(message.organizationId, systemActor("command-dispatch"), { action: "task.send.held", targetId: held.command.id,
        eventKey: `held:${held.command.id}`, agentId: held.command.agentId, taskId: held.command.taskId ?? null, data: { errorKind } });
      // The agent may have the message, and it may have asked the same again while that was on its way.
      else if (status !== "failed" && command?.action === "send" && command.taskId) await ports.lookAgain(message.organizationId, command.taskId);
      // This is where the outcome is first known, and only one worker gets here, so whoever approved the text is told once.
      const delivery = held ? held.delivery : await ports.gate.delivery(message.aggregateId);
      if (delivery) await enqueueNotificationEvent(ports.outbox, message.organizationId,
        { kind: held ? "approval.not_sent" : "approval.not_received", subjectId: delivery.requestId, toMembershipId: delivery.reviewerMembershipId, ...(command?.taskId ? { taskId: command.taskId } : {}), ...(held && errorKind ? { detail: errorKind } : {}) }, now);
    });
  }
}
