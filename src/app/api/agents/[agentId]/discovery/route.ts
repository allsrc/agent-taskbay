import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { readDiscoveryStatus } from "@/server/runtime/agent-settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How task discovery is set for this agent and what it has done. */
async function handleGET(_request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  try {
    const agent = await agentRegistry().as(actor).get((await context.params).agentId);
    const status = agent && await readDiscoveryStatus(actor, agent.id);
    if (!status) return Response.json({ error: { message: "Unknown agent.", kind: "unknown_agent" } }, { status: 404 });
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
