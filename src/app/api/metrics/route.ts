import { metricsResponse } from "@/server/runtime/metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Prometheus metrics for this web process. Off (404) unless A2A_METRICS_TOKEN is set; then a scraper sends it as a bearer
 * token. No session, no organization data: counts and timings only.
 */
export async function GET(request: Request) {
  const result = await metricsResponse("web", request.headers.get("authorization"));
  return new Response(result.body, { status: result.status, headers: { "Content-Type": result.contentType, "Cache-Control": "no-store" } });
}
