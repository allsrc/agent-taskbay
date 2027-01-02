import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import { legacyCommandResponse } from "@/server/application/services/command-query";
import { acceptCommand, waitForCommand, compatibilityCommandKey } from "@/server/runtime/commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
/** Compatibility blocking response over durable command dispatch. */
async function handlePOST(request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  try {
    const agent = await agentRegistry().as(actor).get((await context.params).agentId);
    if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404 });
    const body = await readJsonRequest<{ messageId?: string; tenant?: string }>(request);
    const command = await acceptCommand(actor, agent.id, body, request.headers.get("Idempotency-Key") ?? compatibilityCommandKey(agent.id, body?.tenant, body?.messageId));
    return Response.json(legacyCommandResponse(await waitForCommand(actor, command.id, request.signal)), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
