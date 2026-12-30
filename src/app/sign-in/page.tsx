import type { Metadata, Route } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { resolvePrincipal, SESSION_COOKIE } from "@/server/runtime/identity";
import { safeReturnTo } from "@/server/runtime/sign-in";

export const metadata: Metadata = { title: "Sign in" };

/** Where a failed sign-in ends. While nobody is signed in, `IdentityBoundary` shows the card instead of this page. */
export default async function SignInPage({ searchParams }: { searchParams: Promise<{ returnTo?: string | string[] }> }) {
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const signedIn = await resolvePrincipal(session).catch(() => undefined);
  if (!signedIn) return null;
  const { returnTo } = await searchParams;
  redirect(safeReturnTo(typeof returnTo === "string" ? returnTo : null) as Route);
}
