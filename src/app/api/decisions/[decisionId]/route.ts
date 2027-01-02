import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { detailView, readDecision } from "@/server/runtime/decisions";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ decisionId: string }> }, actor: PersonActor) {
  try {
    const detail = await readDecision(actor, (await context.params).decisionId);
    return detail ? Response.json(detailView(detail, actor), { headers: { "Cache-Control": "no-store" } }) :
      Response.json({ error: { message: "Decision request not found." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
