"use client"

import * as React from "react"
import { LogInIcon } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { apiFetch, SESSION_ENDED } from "@/lib/api-fetch"
import { queuedRead } from "@/lib/queued-read"
import { subscribeTaskFreshness } from "@/lib/task-freshness"

const reloadPage = () => window.location.reload()

/** Signing in again and coming back to the screen the person is on. The server accepts only paths of this console. */
export const signInAgainHref = ({ pathname, search }: { pathname: string; search: string }) =>
  `/api/auth/login?returnTo=${encodeURIComponent(pathname + search)}`

/**
 * True once a request of this page found that the person is signed out, until they are signed in again, for example in another
 * tab. If someone else signed in, or the person's role changed, the page reloads: what it holds is not theirs to see.
 */
export function useSessionEnded({ membershipId, role }: { membershipId: string; role: string }, startAnew = reloadPage) {
  const [ended, setEnded] = React.useState(false)
  React.useEffect(() => {
    const show = () => setEnded(true)
    window.addEventListener(SESSION_ENDED, show)
    return () => window.removeEventListener(SESSION_ENDED, show)
  }, [])
  React.useEffect(() => {
    if (!ended) return
    const controller = new AbortController()
    const check = queuedRead(async () => {
      // Still signed out, or the server cannot be reached: the next signal asks again.
      const session = await apiFetch<{ user: { membershipId: string; role: string } }>("/api/auth/session", { signal: controller.signal }).catch(() => undefined)
      if (!session || controller.signal.aborted) return
      if (session.user.membershipId === membershipId && session.user.role === role) setEnded(false)
      else startAnew()
    }, controller.signal)
    const ask = () => { void check() }
    const unsubscribe = subscribeTaskFreshness(ask)
    window.addEventListener("focus", ask)
    return () => { controller.abort(); unsubscribe(); window.removeEventListener("focus", ask) }
  }, [ended, membershipId, role, startAnew])
  return ended
}

/**
 * A bar over the screen while `useSessionEnded`. It does not cover the screen: text that was typed and not sent can still be
 * copied before signing in again. On a phone it sticks under the top bar, above the header a screen sticks there itself.
 */
export function SessionEnded() {
  return (
    <div role="alert" className="top-chrome sticky z-35 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/35 bg-card px-4 py-2.5 text-sm md:static">
      <p className="min-w-0 flex-1 basis-56">
        <span className="font-medium">Your session ended.</span> <span className="text-muted-foreground">Copy anything you have not sent, then sign in again.</span>
      </p>
      {/* A full navigation starts the server's sign-in flow. The address is read on click, so it is the current one. */}
      <a href="/api/auth/login" onClick={(event) => { event.currentTarget.href = signInAgainHref(window.location) }} className={buttonVariants({ size: "sm" })}>
        <LogInIcon /> Sign in again
      </a>
    </div>
  )
}
