import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { sendTestNotification } from "@/server/runtime/notifications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(_request: Request, _context: unknown, actor: PersonActor) {
  try { await sendTestNotification(actor); return Response.json({ queued: true }, { status: 202, headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error, 400); }
}

export const POST = authenticatedRoute("administer", handlePOST, "web");
