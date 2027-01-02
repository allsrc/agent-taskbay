import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { listEligibleReviewers } from "@/server/runtime/decisions";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const params = new URL(request.url).searchParams;
    const reviewers = await listEligibleReviewers(actor, params.get("taskId") ?? "", { forProposal: params.get("for") === "proposal" });
    return reviewers ? Response.json({ reviewers }, { headers: { "Cache-Control": "no-store" } }) :
      Response.json({ error: { message: "Task not found." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("operate", handleGET, "web");
