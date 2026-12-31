import { cookies } from "next/headers";
import { AppShell } from "@/components/app-shell";
import { SignInCard, SignInFrame } from "@/components/sign-in-card";
import { resolvePrincipal, SESSION_COOKIE, usesDevelopmentSignIn } from "@/server/runtime/identity";

export async function IdentityBoundary({ children }: { children: React.ReactNode }) {
  const jar = await cookies();
  let principal: Awaited<ReturnType<typeof resolvePrincipal>>;
  let unavailable = false;
  try {
    principal = await resolvePrincipal(jar.get(SESSION_COOKIE)?.value);
  } catch {
    unavailable = true; // The log has the cause.
  }
  if (unavailable) return <SignInFrame>
    <div className="space-y-1.5" role="alert">
      <h1 className="font-heading text-xl font-semibold tracking-tight">Agent Taskbay is not available</h1>
      <p className="text-muted-foreground text-sm">Nobody can sign in at the moment. Contact your administrator: the cause is in the server log.</p>
    </div>
  </SignInFrame>;
  if (principal) return <AppShell identity={{ userId: principal.userId, membershipId: principal.membershipId, displayName: principal.displayName, role: principal.role, development: usesDevelopmentSignIn() }}>{children}</AppShell>;
  return <SignInCard />;
}
