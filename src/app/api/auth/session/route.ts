import { authenticatedRoute } from "@/server/http/authenticated-route";
import { sessionView } from "@/server/runtime/sign-in";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = authenticatedRoute("read", async (_request, _context, actor) =>
  Response.json(sessionView(actor), { headers: { "Cache-Control": "no-store" } }), "web");
