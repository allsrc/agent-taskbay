import { NextResponse } from "next/server";
import { SignInError } from "@/server/runtime/sign-in";

const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export const redirectTo = (location: string) => new NextResponse(null, { status: 303, headers: { ...headers, Location: location } });

/** To the sign-in page, with a reason code and nothing the provider said. The address is relative, so it needs no valid configuration and never repeats a Host header. */
export function redirectToFailure(error: unknown) {
  const { reason, returnTo } = error instanceof SignInError ? error : new SignInError("configuration");
  return redirectTo(`/sign-in?${new URLSearchParams({ reason, ...(returnTo ? { returnTo } : {}) })}`);
}
