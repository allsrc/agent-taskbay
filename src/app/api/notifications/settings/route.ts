import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { createMyChannels, myChoiceSchema } from "@/server/runtime/channels/my-channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  try { return Response.json(await createMyChannels().read(actor), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error, 500); }
}
/** One choice at a time. Each change answers with what the page shows next. */
async function handlePUT(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const input = myChoiceSchema.safeParse(await readJsonRequest(request)), mine = createMyChannels();
    if (!input.success) return Response.json({ error: { message: "Send either { accountId, notify } or { quietHours }." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    await mine.choose(actor, input.data);
    return Response.json(await mine.read(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
export const PUT = authenticatedRoute("read", handlePUT, "web");
