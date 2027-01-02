import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { parseChannelKind, readNotSent } from "@/server/runtime/channels/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, context: { params: Promise<{ kind: string }> }, actor: PersonActor) {
  try { return Response.json({ items: await readNotSent(actor, parseChannelKind((await context.params).kind)) }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("administer", handleGET, "web");
