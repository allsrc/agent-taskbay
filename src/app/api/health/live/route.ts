export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness: the process answers HTTP. It touches nothing else, so a database outage never restarts the web process. */
export function GET() {
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
