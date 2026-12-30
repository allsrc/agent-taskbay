import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { SESSION_COOKIE } from "@/server/runtime/identity";
import { signOut } from "@/server/runtime/sign-in";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const POST = authenticatedRoute("read", async (_request, _context, actor) => {
  await signOut(actor, (await cookies()).get(SESSION_COOKIE)?.value);
  const response = NextResponse.json({ signedOut: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}, "web");
