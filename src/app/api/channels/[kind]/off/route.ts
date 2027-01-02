import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { createChannelSettings, parseChannelKind, readChannels } from "@/server/runtime/channels/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(_request: Request, context: { params: Promise<{ kind: string }> }, actor: PersonActor) {
  try {
    await createChannelSettings().turnOff(actor, parseChannelKind((await context.params).kind));
    return Response.json(await readChannels(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const POST = authenticatedRoute("administer", handlePOST, "web");
