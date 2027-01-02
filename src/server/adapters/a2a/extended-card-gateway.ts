import { executeOperation } from "./gateway";
import type { ExtendedCardGateway } from "../../application/ports/extended-card";
import type { AgentRecord, JsonValue } from "../../domain/persistence-model";
import { agentConnection, type AgentCredentials } from "./agent-connection";
import { ExplainedError } from "../../domain/explained-error";
import { classifyRemoteError } from "./remote-error-map";

export class SdkExtendedCardGateway implements ExtendedCardGateway {
  constructor(private readonly credentials: AgentCredentials) {}

  async fetch(agent: AgentRecord) {
    try {
      const response = await executeOperation({ connection: await agentConnection(agent, this.credentials), action: "extendedCard" });
      return { card: response.result as JsonValue, signatureStatus: response.cardTrust ?? "unsigned" };
    } catch (error) {
      if (classifyRemoteError(error)?.kind === "extended_card_not_configured") return undefined;
      // Never expose a remote message, credentials, or a card in an error response.
      throw new ExplainedError("Extended Agent Card fetch failed.");
    }
  }
}
