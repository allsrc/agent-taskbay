import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { confirmLinkSchema, createMyChannels, parseLinkId } from "@/server/runtime/channels/my-channels";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request, { params }: { params: Promise<{ accountId: string }> }, actor: PersonActor) {
  try {
    const input = confirmLinkSchema.safeParse(await readJsonRequest(request)), mine = createMyChannels();
    if (!input.success) return Response.json({ error: { message: "Send the code as { code }." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    await mine.confirm(actor, parseLinkId((await params).accountId), input.data.code ?? null);
    return Response.json(await mine.read(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const POST = authenticatedRoute("read", handlePOST, "web");
