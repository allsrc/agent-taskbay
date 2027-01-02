import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { assignmentView, createWorkflowService, dueSchema, parseWorkflowBody } from "@/server/runtime/workflow";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { params: Promise<{ taskId: string }> }, actor: PersonActor) {
  try {
    const body = parseWorkflowBody(dueSchema, await readJsonRequest(request));
    const assignment = await createWorkflowService().setDue(actor, (await context.params).taskId, body.dueAt ? new Date(body.dueAt) : null);
    return Response.json({ assignment: assignmentView(assignment) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
