import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { readApprovalAudience } from "@/server/runtime/channels/approvals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who is told about a new approval of this agent. `read` is only the budget of requests: the function asks for operate access to the agent. */
async function handleGET(_request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  try {
    const audience = await readApprovalAudience(actor, (await context.params).agentId);
    if (audience === undefined) return Response.json({ error: { message: "Unknown agent.", kind: "unknown_agent" } }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json(audience, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
