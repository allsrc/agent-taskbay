import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { refreshExtendedCard } from "@/server/runtime/extended-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(_request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  try {
    const agent = await agentRegistry().as(actor).get((await context.params).agentId);
    if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
    const result = await refreshExtendedCard(actor, agent.id);
    return Response.json(result ?? { available: false }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export const POST = authenticatedRoute("administer", handlePOST, "web");
