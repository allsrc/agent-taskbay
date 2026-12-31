import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createWorkflowService, noteSchema, noteView, parseWorkflowBody } from "@/server/runtime/workflow";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, context: { params: Promise<{ taskId: string }> }, actor: PersonActor) {
  try {
    const body = parseWorkflowBody(noteSchema, await readJsonRequest(request));
    const note = await createWorkflowService().addNote(actor, (await context.params).taskId, body);
    return Response.json({ note: noteView(note) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
