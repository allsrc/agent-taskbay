import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createMyChannels, startLinkSchema } from "@/server/runtime/channels/my-channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Asks for a code. Only ever for the person who is signed in: there is no way to name somebody else. */
async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const input = startLinkSchema.safeParse(await readJsonRequest(request)), mine = createMyChannels();
    if (!input.success) return Response.json({ error: { message: "Send the channel and what to look for as { kind, typed }." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    await mine.startLink(actor, input.data.kind, input.data.typed);
    return Response.json(await mine.read(actor), { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const POST = authenticatedRoute("read", handlePOST, "web");
