import { authenticatedRoute } from "@/server/http/authenticated-route";
import { NextResponse } from "next/server";
import { discoverRegisteredAgent } from "@/server/runtime/agent-discovery";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import type { CatalogEntry } from "@/shared/agent-types";
import { readJsonRequest } from "@/server/http/request-guard";
import { readExtendedCard } from "@/server/runtime/extended-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Service-catalog view (design doc §7.2.1): admin-curated registry of the
 * org's known agents, each surfacing its advertised skills. A card that
 * fails discovery still appears, with `error` set, rather than disappearing
 * from the catalog silently.
 */
async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  const agents = await agentRegistry().as(actor).list();
  const entries: CatalogEntry[] = await Promise.all(agents.map(async (agent) => {
    try {
      const discovery = await discoverRegisteredAgent(agent, agentRegistry().as(actor));
      const card = discovery.card as { name?: string; description?: string; skills?: CatalogEntry["skills"] };
      return { id: agent.id, cardUrl: agent.cardUrl, source: agent.source, nickname: agent.nickname, streamReplaysChunks: agent.streamReplaysChunks ?? false, name: card.name, description: card.description, skills: card.skills, card: discovery.card, trust: discovery.trust, connection: discovery.connection,
        extendedCard: await readExtendedCard(agent.id),
        extensions: { required: discovery.sideband?.requiredUris ?? [], unsupportedRequired: discovery.sideband?.unsupportedRequiredUris ?? [], override: agent.extensionOverride ?? false } };
    } catch (error) {
      return { id: agent.id, cardUrl: agent.cardUrl, source: agent.source, nickname: agent.nickname, error: error instanceof Error ? error.message : "Agent discovery failed." };
    }
  }));
  return NextResponse.json({ agents: entries }, { headers: { "Cache-Control": "no-store" } });
}

/** Catalog management (design doc's "next features"): register a new agent by its Agent Card URL. */
async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const body = await readJsonRequest<{ cardUrl?: string; nickname?: string | null }>(request);
    if (!body.cardUrl?.trim()) throw new Error("cardUrl is required.");
    const agent = await agentRegistry().as(actor).add(body.cardUrl, body.nickname);
    return NextResponse.json({ agent }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 400);
  }
}

export const GET = authenticatedRoute("read", handleGET, "web");
export const POST = authenticatedRoute("administer", handlePOST, "web");
