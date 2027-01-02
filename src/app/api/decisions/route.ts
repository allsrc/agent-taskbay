import { authenticatedRoute } from "@/server/http/authenticated-route";
import { conditionalJson } from "@/server/http/conditional-json";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createDecisionService, listDecisions, openDecisionSchema, parseBody, readConversationApprovals, toAction, requestView } from "@/server/runtime/decisions";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = ["pending", "approved", "rejected", "changes_requested", "expired", "superseded"] as const;

async function handleGET(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const params = new URL(request.url).searchParams;
    const conversationOf = params.get("conversationOf");
    if (conversationOf !== null) {
      const found = await readConversationApprovals(actor, conversationOf);
      return found ? conditionalJson(request, found) : Response.json({ error: { message: "Task not found." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const status = params.get("status");
    if (status && !(STATUSES as readonly string[]).includes(status)) return Response.json({ error: { message: "Unknown status." } }, { status: 400 });
    const requests = await listDecisions(actor, { status: (status ?? undefined) as (typeof STATUSES)[number] | undefined,
      taskId: params.get("taskId") ?? undefined, mine: params.get("assigned") === "me" });
    return conditionalJson(request, { decisions: requests });
  } catch (error) { return apiError(error, 400); }
}

async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const body = parseBody(openDecisionSchema, await readJsonRequest(request));
    const key = body.requestKey ?? request.headers.get("Idempotency-Key") ?? "";
    const { requestKey: _ignored, expiresAt, action, ...rest } = body;
    void _ignored;
    const result = await createDecisionService().open({ ...rest, principal: actor, requestKey: key, expiresAt: new Date(expiresAt),
      action: toAction(action) });
    return Response.json({ decision: requestView(result.request) }, { status: result.created ? 201 : 200,
      headers: { "Cache-Control": "no-store", Location: `/api/decisions/${result.request.id}` } });
  } catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
export const POST = authenticatedRoute("operate", handlePOST, "web");
