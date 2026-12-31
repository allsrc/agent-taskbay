import type { EntityManager } from "@mikro-orm/core";
import type { AgentCardReader, StoredCard } from "../../application/ports/agent-registry";

/**
 * Reads the newest public and extended card of many agents in one query. Older releases stored a public card on every page load, so an
 * agent can have thousands: the newest one is taken from the end of the index, never by sorting them all. Extended cards are few, and most
 * agents have none, so they are filtered first; looking for one per agent would walk through all its public cards.
 */
export class DatabaseAgentCardReader implements AgentCardReader {
  constructor(private readonly em: EntityManager) {}

  async latest(agentIds: readonly string[]): Promise<StoredCard[]> {
    if (!agentIds.length) return [];
    const wanted = agentIds.map(() => "?").join(", ");
    const rows = await this.em.getConnection().execute(
      `select newest.* from agents a cross join lateral (
         select agent_id, kind, normalized_card_json, signature_status, fetched_at from agent_card_snapshots
         where agent_id = a.id and kind = 'public' order by fetched_at desc limit 1) newest
       where a.id in (${wanted})
       union all
       (select distinct on (agent_id) agent_id, kind, normalized_card_json, signature_status, fetched_at from agent_card_snapshots
        where kind = 'extended' and agent_id in (${wanted}) order by agent_id, fetched_at desc)`, [...agentIds, ...agentIds], "all", this.em.getTransactionContext()) as Array<{
      agent_id: string; kind: "public" | "extended"; normalized_card_json: StoredCard["normalizedCardJson"]; signature_status: string; fetched_at: Date | string }>;
    return rows.map((row) => ({ agentId: row.agent_id, kind: row.kind, normalizedCardJson: row.normalized_card_json, signatureStatus: row.signature_status, fetchedAt: new Date(row.fetched_at) }));
  }
}
