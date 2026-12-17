import { cachedReadiness } from "@/server/runtime/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Readiness: configuration loads, the database answers and its schema matches this release. 200 when ready, 503 otherwise. */
export async function GET() {
  const readiness = await cachedReadiness();
  return Response.json(readiness, { status: readiness.status === "ready" ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
