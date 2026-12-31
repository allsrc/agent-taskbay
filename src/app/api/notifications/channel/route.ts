import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { channelStatus } from "@/server/runtime/notifications";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  try { return Response.json(await channelStatus(actor), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error, 400); }
}

export const GET = authenticatedRoute("administer", handleGET, "web");
