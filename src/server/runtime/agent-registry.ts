import { DatabaseAgentRegistry } from "../adapters/db/agent-registry";
import type { AgentDirectory } from "../application/ports/agent-registry";

let registry: AgentDirectory | undefined;

/** The agent catalog. Ask it as someone: `agentRegistry().as(actor)`. */
export function agentRegistry(): AgentDirectory {
  registry ??= new DatabaseAgentRegistry();
  return registry;
}
