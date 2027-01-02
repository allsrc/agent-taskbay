import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { createMyChannels, parseLinkId } from "@/server/runtime/channels/my-channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One's own link, or for an administrator anybody's. Answers with the settings of the person who asked. */
async function handleDELETE(_request: Request, { params }: { params: Promise<{ accountId: string }> }, actor: PersonActor) {
  try {
    const mine = createMyChannels();
    await mine.unlink(actor, parseLinkId((await params).accountId));
    return Response.json(await mine.read(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const DELETE = authenticatedRoute("read", handleDELETE, "web");
