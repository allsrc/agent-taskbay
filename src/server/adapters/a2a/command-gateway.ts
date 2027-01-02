import { agentConnection, type AgentCredentials } from "./agent-connection";
import { executeOperation, type CardSink } from "./gateway";
import type { A2ACommandGateway } from "../../application/ports/command-dispatch";
import { HeldMessage, SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { classifyRemoteError } from "./remote-error-map";
import { RemoteRejection } from "../../application/ports/remote-errors";
import type { AgentRecord, TaskCommandRecord, JsonValue } from "../../domain/persistence-model";

export class SdkCommandGateway implements A2ACommandGateway {
  constructor(private readonly credentials: AgentCredentials, private readonly onCard?: CardSink) {}
  async dispatch(agent: AgentRecord, command: TaskCommandRecord, params: Record<string, JsonValue>, beforeSend?: () => Promise<void>): Promise<JsonValue> {
    let dispatched = false;
    let held: HeldMessage | undefined;
    try {
      const response = await executeOperation({ connection: await agentConnection(agent, this.credentials),
        action: command.action, params, sessionId: command.id, requestId: command.id,
        onCard: (card) => this.onCard?.(agent, card),
        onDispatch: async () => {
          // Kept here, because a protected connection replaces every error that passes through it.
          try { await beforeSend?.(); } catch (error) { if (error instanceof HeldMessage) held = error; throw error; }
          dispatched = true;
        } });
      const raw = response.result as Record<string, unknown>;
      return { [raw.status ? "task" : "message"]: raw,
        ...(command.action === "send" && !params.taskId && response.tenant ? { tenant: response.tenant } : {}) } as JsonValue;
    } catch (error) {
      if (held) throw held;
      if (!dispatched) throw new SafeDispatchRetry("Discovery failed before remote dispatch.");
      // A definite A2A refusal means the agent did not act; anything else after dispatch stays uncertain.
      const refusal = classifyRemoteError(error);
      if (refusal) throw new RemoteRejection(refusal.kind, refusal.code);
      throw error;
    }
  }
}
