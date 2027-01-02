import { NextResponse } from "next/server";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { readJsonRequest, RequestValidationError } from "@/server/http/request-guard";
import { previewAgentCard } from "@/server/runtime/agent-discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fetches and validates an Agent Card without registering it (step 1 of "Connect an agent"). SSRF checks live in the gateway. */
async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const body = await readJsonRequest<{ cardUrl?: string }>(request);
    if (!body.cardUrl?.trim()) throw new RequestValidationError("cardUrl is required.");
    return NextResponse.json(await previewAgentCard(actor, body.cardUrl.trim()), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 400);
  }
}

export const POST = authenticatedRoute("administer", handlePOST, "web");
