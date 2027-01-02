import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import { commandView } from "@/server/application/services/command-query";
import { acceptCommand } from "@/server/runtime/commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  try {
    const agent = await agentRegistry().as(actor).get((await context.params).agentId);
    if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404 });
    const command = await acceptCommand(actor, agent.id, await readJsonRequest(request), request.headers.get("Idempotency-Key") ?? "");
    return Response.json({ command: commandView(command) }, { status: 202,
      headers: { "Cache-Control": "no-store", Location: `/api/commands/${command.id}` } });
  } catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
