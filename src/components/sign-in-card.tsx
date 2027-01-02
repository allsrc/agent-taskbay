"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Logo } from "@/components/brand/logo";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { Callout } from "@/components/patterns/data-display";
import { buttonVariants } from "@/components/ui/button";
import type { SignInReason } from "@/shared/sign-in";
import type { Tone } from "@/shared/tone";
import { cn } from "@/lib/utils";

interface Problem { tone: Tone; title: string; text: string; /** Signing in the same way again would end the same way. */ needsOtherAccount?: boolean }

export const SIGN_IN_PROBLEMS: Record<SignInReason, Problem> = {
  denied: { tone: "warning", title: "Sign-in was refused", needsOtherAccount: true,
    text: "It was cancelled, or your organization does not let this account use Agent Taskbay. Ask an administrator, or use another account." },
  not_a_member: { tone: "warning", title: "This account has no access yet", needsOtherAccount: true,
    text: "You signed in, but nobody has added this account here. Ask an administrator to add you, or use another account." },
  expired: { tone: "warning", title: "That sign-in is no longer valid", text: "It took too long, or it was already used or replaced in another tab. Sign in again." },
  provider: { tone: "danger", title: "Your organization's sign-in service did not answer correctly", text: "Try again. If it keeps happening, tell your administrator: the cause is in the server log." },
  configuration: { tone: "danger", title: "Sign-in has a problem on this server", text: "Tell your administrator. The cause is in the server log." },
  too_many: { tone: "warning", title: "Too many sign-ins at once", text: "Wait a minute, then sign in again." },
};

/** The address that starts a sign-in and comes back to `returnTo`. The server checks where that leads. */
export function signInAddress(returnTo: string | null, chooseAccount = false) {
  const query = new URLSearchParams({ ...(returnTo ? { returnTo } : {}), ...(chooseAccount ? { chooseAccount: "1" } : {}) }).toString();
  return `/api/auth/login${query ? `?${query}` : ""}`;
}

/** The page around everything a person without a session can see. */
export function SignInFrame({ children }: { children: React.ReactNode }) {
  return <main className="relative flex min-h-dvh flex-1 items-center justify-center p-4 sm:p-6">
    {/* Fades out to the right, so it has no edge beside the space kept for a scrollbar. */}
    <div className="pointer-events-none absolute inset-0 [mask-image:linear-gradient(to_right,black_80%,transparent)]" aria-hidden><div className="glow-brand size-full" /></div>
    <div className="bg-card relative w-full max-w-sm space-y-5 rounded-xl border p-6 shadow-elevated">
      <Logo />
      {children}
    </div>
  </main>;
}

/** Shown instead of any page while nobody is signed in, so signing in can lead back to that page. */
export function SignInCard() {
  const pathname = usePathname(), query = useSearchParams();
  const onSignInPage = pathname === "/sign-in";
  const returnTo = onSignInPage ? query.get("returnTo") : `${pathname}${query.size ? `?${query}` : ""}`;
  const reason = onSignInPage ? query.get("reason") : null;
  const problem = reason && Object.hasOwn(SIGN_IN_PROBLEMS, reason) ? SIGN_IN_PROBLEMS[reason as SignInReason] : undefined;
  const actions = [
    { label: problem ? "Try again" : "Sign in", href: signInAddress(returnTo) },
    { label: "Use another account", href: signInAddress(returnTo, true) },
  ];
  if (problem?.needsOtherAccount) actions.reverse();
  return <SignInFrame>
    <ScreenTitle title="Sign in" />
    <div className="space-y-1.5">
      <h1 className="font-heading text-xl font-semibold tracking-tight">Sign in to Agent Taskbay</h1>
      <p className="text-muted-foreground text-sm">Use your organization account to access agents and tasks.</p>
    </div>
    {problem && <Callout tone={problem.tone} title={problem.title}>{problem.text}</Callout>}
    {/* Links, not client navigation: a full page load starts the sign-in on the server. */}
    <div className="space-y-2">
      {actions.map(({ label, href }, index) => <a key={label} href={href} className={cn(buttonVariants({ size: "lg", variant: index ? "outline" : "default" }), "h-11 w-full sm:h-9")}>{label}</a>)}
    </div>
  </SignInFrame>;
}
