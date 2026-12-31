import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { openFreshness } from "@/server/runtime/freshness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(request: Request, _context: unknown, actor: PersonActor) {
  try {
    // Like task reads, scope comes from the person, never a query/header selector.
    return new Response(await openFreshness(actor, request.signal), {
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no" },
    });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
