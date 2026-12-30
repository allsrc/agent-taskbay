"use client"

import * as React from "react"
import { LogInIcon } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { SESSION_ENDED } from "@/lib/api-fetch"

/** Signing in again and coming back to the screen the person is on. The server accepts only paths of this console. */
export const signInAgainHref = ({ pathname, search }: { pathname: string; search: string }) =>
  `/api/auth/login?returnTo=${encodeURIComponent(pathname + search)}`

/** True once a request of this page found that the person is signed out. */
export function useSessionEnded() {
  const [ended, setEnded] = React.useState(false)
  React.useEffect(() => {
    const show = () => setEnded(true)
    window.addEventListener(SESSION_ENDED, show)
    return () => window.removeEventListener(SESSION_ENDED, show)
  }, [])
  return ended
}

/**
 * A bar over the screen while `useSessionEnded`. It does not cover the screen: text that was typed and not sent can still be
 * copied before signing in again.
 */
export function SessionEnded() {
  return (
    <div role="alert" className="top-chrome sticky z-30 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-warning/35 bg-card px-4 py-2.5 text-sm md:static">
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
