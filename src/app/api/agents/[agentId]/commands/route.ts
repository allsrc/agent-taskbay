import { authenticatedRoute } from "@/server/runtime/identity";
import { agentRegistry } from "@/server/runtime/agent-registry";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import { acceptCommand, commandView } from "@/server/runtime/commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request, context: { params: Promise<{ agentId: string }> }) {
  try {
    const agent = await agentRegistry().get((await context.params).agentId);
    if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404 });
    const command = await acceptCommand(agent.id, await readJsonRequest(request), request.headers.get("Idempotency-Key") ?? "");
    return Response.json({ command: commandView(command) }, { status: 202,
      headers: { "Cache-Control": "no-store", Location: `/api/commands/${command.id}` } });
  } catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("operate", handlePOST);
