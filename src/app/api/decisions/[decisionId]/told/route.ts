import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { readTold } from "@/server/runtime/channels/approvals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who was written to about this approval. `read` is only the budget of requests: the function asks for operate access to the agent. */
async function handleGET(_request: Request, context: { params: Promise<{ decisionId: string }> }, actor: PersonActor) {
  try {
    const told = await readTold(actor, (await context.params).decisionId);
    if (told === undefined) return Response.json({ error: { message: "Decision request not found." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
    return Response.json(told, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
