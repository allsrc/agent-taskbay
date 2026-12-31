import type { EntityManager } from "@mikro-orm/core";
import type { AgentCardReader, StoredCard } from "../../application/ports/agent-registry";

/** Reads the newest public and extended card of many agents in one query. */
export class DatabaseAgentCardReader implements AgentCardReader {
  constructor(private readonly em: EntityManager) {}

  async latest(agentIds: readonly string[]): Promise<StoredCard[]> {
    if (!agentIds.length) return [];
    const rows = await this.em.getConnection().execute(
      `select distinct on (agent_id, kind) agent_id, kind, normalized_card_json, signature_status, fetched_at from agent_card_snapshots
       where agent_id in (${agentIds.map(() => "?").join(", ")}) order by agent_id, kind, fetched_at desc`, [...agentIds], "all", this.em.getTransactionContext()) as Array<{
      agent_id: string; kind: "public" | "extended"; normalized_card_json: StoredCard["normalizedCardJson"]; signature_status: string; fetched_at: Date | string }>;
    return rows.map((row) => ({ agentId: row.agent_id, kind: row.kind, normalizedCardJson: row.normalized_card_json, signatureStatus: row.signature_status, fetchedAt: new Date(row.fetched_at) }));
  }
}
