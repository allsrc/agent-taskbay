import { DatabaseAgentRegistry } from "../adapters/db/agent-registry";
import type { AgentRegistry } from "../application/ports/agent-registry";

export type { AgentRegistry, RegisteredAgent } from "../application/ports/agent-registry";
export { legacyAgentIdFromCardUrl as agentIdFromCardUrl } from "../application/services/agent-catalog";

let registry: AgentRegistry | undefined;

export function agentRegistry(): AgentRegistry {
  registry ??= new DatabaseAgentRegistry();
  return registry;
}
