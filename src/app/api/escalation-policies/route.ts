import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createWorkflowService, listPolicies, parseWorkflowBody, policySchema, policyView } from "@/server/runtime/workflow";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  try { return Response.json(await listPolicies(actor), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error, 400); }
}
async function handlePUT(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const policy = await createWorkflowService().setPolicy(actor, parseWorkflowBody(policySchema, await readJsonRequest(request)));
    return Response.json({ policy: policyView(policy) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("administer", handleGET, "web");
export const PUT = authenticatedRoute("administer", handlePUT, "web");
