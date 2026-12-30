import { authenticatedRoute } from "@/server/runtime/identity";
import { NextResponse } from "next/server";
import { discoverRegisteredAgent } from "@/server/runtime/agent-discovery";
import { agentRegistry } from "@/server/runtime/agent-registry";
import { apiError } from "@/server/http/api-response";
import type { ConnectionView } from "@/shared/connection-interface";
import type { ExtendedCardView } from "@/shared/extended-card";
import { readJsonRequest } from "@/server/http/request-guard";
import { readExtendedCard } from "@/server/runtime/extended-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface CatalogEntry {
  id: string;
  cardUrl: string;
  source: "env" | "managed";
  /** The administrator's own name for this agent; `name` is what its card advertises. */
  nickname?: string;
  name?: string;
  description?: string;
  skills?: Array<{ id: string; name: string; description: string; tags: string[] }>;
  card?: unknown;
  extendedCard?: ExtendedCardView;
  error?: string;
  trust?: string;
  /** Extensions the card requires: which ones Taskbay cannot honor, and whether an administrator allowed sending anyway. */
  connection?: ConnectionView;
  extensions?: { required: string[]; unsupportedRequired: string[]; override: boolean };
}

/**
 * Service-catalog view (design doc §7.2.1): admin-curated registry of the
 * org's known agents, each surfacing its advertised skills. A card that
 * fails discovery still appears, with `error` set, rather than disappearing
 * from the catalog silently.
 */
async function handleGET() {
  const agents = await agentRegistry().list();
  const entries: CatalogEntry[] = await Promise.all(agents.map(async (agent) => {
    try {
      const discovery = await discoverRegisteredAgent(agent);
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
async function handlePOST(request: Request) {
  try {
    const body = await readJsonRequest<{ cardUrl?: string; nickname?: string | null }>(request);
    if (!body.cardUrl?.trim()) throw new Error("cardUrl is required.");
    const agent = await agentRegistry().add(body.cardUrl, body.nickname);
    return NextResponse.json({ agent }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 400);
  }
}

export const GET = authenticatedRoute("read", handleGET);
export const POST = authenticatedRoute("administer", handlePOST);
