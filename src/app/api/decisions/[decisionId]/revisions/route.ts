import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createDecisionService, parseBody, toAction, requestView, reviseDecisionSchema, revisionView } from "@/server/runtime/decisions";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { params: Promise<{ decisionId: string }> }, actor: PersonActor) {
  try {
    const body = parseBody(reviseDecisionSchema, await readJsonRequest(request));
    const result = await createDecisionService().revise({ principal: actor, requestId: (await context.params).decisionId,
      expectedRevision: body.expectedRevision, action: toAction(body.action) });
    return Response.json({ decision: requestView(result.request), revision: revisionView(result.revision) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
