import type { CatalogEntry } from "./agent-types";

export type AgentStatus = "ready" | "no_supported_interface" | "unreachable" | "checking";

/** Whether an agent can be used now, and if not, why. One rule for every screen. */
export function agentStatus(entry: Pick<CatalogEntry, "connection" | "error" | "reachable" | "checking">): AgentStatus {
  if (entry.reachable === false || entry.error) return "unreachable";
  if (!entry.connection) return "checking";
  // The view names a binding only when the card offers one Taskbay can use.
  return entry.connection.binding === null ? "no_supported_interface" : "ready";
}
