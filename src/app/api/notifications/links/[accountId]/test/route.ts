import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { createMyChannels, parseLinkId } from "@/server/runtime/channels/my-channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(_request: Request, { params }: { params: Promise<{ accountId: string }> }, actor: PersonActor) {
  try {
    const mine = createMyChannels();
    await mine.test(actor, parseLinkId((await params).accountId));
    return Response.json(await mine.read(actor), { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const POST = authenticatedRoute("read", handlePOST, "web");
