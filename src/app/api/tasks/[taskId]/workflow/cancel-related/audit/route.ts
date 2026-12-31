import { authenticatedRoute } from "@/server/http/authenticated-route";
import type { PersonActor } from "@/server/application/ports/actor";
import { recordCancelRelatedAudit } from "@/server/runtime/audit";
import { readJsonRequest } from "@/server/http/request-guard";
import { apiError } from "@/server/http/api-response";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { params: Promise<{ taskId: string }> }, actor: PersonActor) {
  try {
    await recordCancelRelatedAudit(actor, (await context.params).taskId, await readJsonRequest(request));
    return Response.json({ recorded: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}
export const POST = authenticatedRoute("operate", handlePOST, "web");
