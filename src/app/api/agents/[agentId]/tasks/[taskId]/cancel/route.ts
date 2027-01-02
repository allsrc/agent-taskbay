import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { legacyCommandResponse } from "@/server/application/services/command-query";
import { acceptCommand, waitForCommand } from "@/server/runtime/commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
async function handlePOST(request: Request, context: { params: Promise<{ agentId: string; taskId: string }> }, actor: PersonActor) {
  try {
    const { agentId, taskId } = await context.params;
    const agent = await agentRegistry().as(actor).get(agentId);
    if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404 });
    const command = await acceptCommand(actor, agent.id, { action: "cancelTask", taskId, tenant: new URL(request.url).searchParams.get("tenant") ?? "" },
      request.headers.get("Idempotency-Key") ?? crypto.randomUUID());
    return Response.json(legacyCommandResponse(await waitForCommand(actor, command.id, request.signal)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
