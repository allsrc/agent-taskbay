import { z } from "zod";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import { readJsonRequest } from "@/server/http/request-guard";
import type { PersonActor } from "@/server/application/ports/actor";
import { MAX_HISTORY_LENGTH, refreshTaskHistory } from "@/server/runtime/task-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const body = z.object({ historyLength: z.number().int().min(1).max(MAX_HISTORY_LENGTH).optional() }).strict();

async function handlePOST(request: Request, context: { params: Promise<{ taskId: string }> }, actor: PersonActor) {
  try {
    const parsed = body.safeParse(await readJsonRequest(request));
    if (!parsed.success) return Response.json({ error: { message: parsed.error.issues.map((issue) => issue.message).join("; "), kind: "invalid_request" } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    const result = await refreshTaskHistory(actor, (await context.params).taskId, parsed.data);
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error, 502); }
}

export const POST = authenticatedRoute("operate", handlePOST, "web");
