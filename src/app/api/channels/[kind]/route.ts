import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { channelInputSchema, createChannelSettings, parseChannelKind, readChannels } from "@/server/runtime/channels/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ kind: string }> };

/** Each change answers with what the page shows next. */
async function handlePUT(request: Request, context: Context, actor: PersonActor) {
  try {
    const kind = parseChannelKind((await context.params).kind), input = channelInputSchema.safeParse(await readJsonRequest(request));
    // Says nothing about what was sent: a secret may be in the wrong place.
    if (!input.success) return Response.json({ error: { message: "Send the settings as { config, secret, version }." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    await createChannelSettings().save(actor, kind, input.data);
    return Response.json(await readChannels(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}
async function handleDELETE(_request: Request, context: Context, actor: PersonActor) {
  try {
    await createChannelSettings().forget(actor, parseChannelKind((await context.params).kind));
    return Response.json(await readChannels(actor), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 500); }
}

export const PUT = authenticatedRoute("administer", handlePUT, "web");
export const DELETE = authenticatedRoute("administer", handleDELETE, "web");
