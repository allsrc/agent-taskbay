import { after, NextResponse } from "next/server";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { readJsonRequest } from "@/server/http/request-guard";
import { checkAgent, listAgents } from "@/server/runtime/agent-discovery";
import { agentRegistry } from "@/server/runtime/agent-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every agent this person may see, from stored cards, so one agent that never answers holds nobody up. Old answers are renewed afterwards. */
async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  try {
    const { agents, checks } = await listAgents(actor);
    after(() => checks);
    return NextResponse.json({ agents }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 500);
  }
}

/** Registers an agent by its Agent Card URL and asks it for its card once. It stays registered when it does not answer. */
async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const body = await readJsonRequest<{ cardUrl?: string; nickname?: string | null }>(request);
    if (!body.cardUrl?.trim()) throw new Error("cardUrl is required.");
    const agent = await agentRegistry().as(actor).add(body.cardUrl, body.nickname);
    const check = await checkAgent(actor, agent).then(() => ({ reachable: true }),
      (error: unknown) => ({ reachable: false, message: error instanceof Error ? error.message : "The agent could not be reached." }));
    return NextResponse.json({ agent, check }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 400);
  }
}

export const GET = authenticatedRoute("read", handleGET, "web");
export const POST = authenticatedRoute("administer", handlePOST, "web");
