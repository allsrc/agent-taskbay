import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { auditView, createAuditService, parseAuditQuery } from "@/server/runtime/audit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const page = await createAuditService().page(actor, parseAuditQuery(new URL(request.url).searchParams));
    return Response.json(auditView(page, actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
