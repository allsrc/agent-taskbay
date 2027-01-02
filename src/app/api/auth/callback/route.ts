import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { LOGIN_COOKIE, requiredOrigin, SESSION_COOKIE } from "@/server/runtime/identity";
import { completeSignIn, SignInError } from "@/server/runtime/sign-in";
import { redirectTo, redirectToFailure } from "../redirects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const jar = await cookies();
  let response: NextResponse;
  try {
    const { token, returnTo, maxAge } = await completeSignIn({ url: new URL(request.url), attempt: jar.get(LOGIN_COOKIE)?.value ?? "", previousSession: jar.get(SESSION_COOKIE)?.value });
    const required = requiredOrigin();
    response = redirectTo(required.development ? returnTo : new URL(returnTo, required.origin).href);
    response.cookies.set(SESSION_COOKIE, token, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge });
  } catch (error) {
    response = redirectToFailure(error);
    if (error instanceof SignInError && error.attemptOpen) return response;
  }
  response.cookies.set(LOGIN_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 });
  return response;
}
