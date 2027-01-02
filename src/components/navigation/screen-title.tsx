"use client"

import * as React from "react"

const APP = "Agent Taskbay"

/** Which title wins when several are on screen: an open item over the list beside it, and a list over the shell's fallback. */
const LEVELS = { shell: 0, list: 1, screen: 2 } as const

/**
 * Small external store holding the titles on screen, so the browser tab and the persistent mobile top bar (native
 * "collapsing large title" behaviour) follow the open screen without every page re-rendering the shell.
 */
const titles = new Map<symbol, { title: string; level: number; inView: boolean }>()
const listeners = new Set<() => void>()

function best() {
  let found: { title: string; level: number; inView: boolean } | null = null
  for (const entry of titles.values()) if (!found || entry.level >= found.level) found = entry
  return found
}
const current = () => best()?.title ?? null
const forTheBar = () => { const entry = best(); return entry?.inView ? null : entry?.title ?? null }

function changed() {
  const title = current()
  document.title = title ? `${title} · ${APP}` : APP
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The title for the phone's top bar, or null on a screen that keeps its title in view itself. */
export function useBarTitle() {
  return React.useSyncExternalStore(subscribe, forTheBar, () => null)
}

/**
 * Names the screen in the browser tab, in the phone's top bar and in the announcement a screen reader makes after a
 * navigation. Render it once per screen; `Page`, `PageHeader` and `ListPane` do it for you.
 *
 * It sets `document.title` in a layout effect instead of rendering `<title>`: a list and its open item are both mounted, a
 * document may hold only one title, and Next.js reads it for the announcement right after this effect. A title that comes
 * later, with the data of the screen, is announced by `LateTitleAnnouncer`.
 */
export function ScreenTitle({ title, level = "screen", inView = false }: {
  title: string; level?: keyof typeof LEVELS
  /** The screen has a header of its own that stays while it scrolls, so the phone's top bar does not repeat the title. */
  inView?: boolean
}) {
  const [id] = React.useState(() => Symbol("title"))
  React.useLayoutEffect(() => {
    titles.set(id, { title, level: LEVELS[level], inView })
    changed()
    return () => {
      titles.delete(id)
      changed()
    }
  }, [id, title, level, inView])
  return null
}

/**
 * Reads out a title that arrives after the navigation, such as the name of a task that is still loading. Next.js announces only
 * the title it finds as the navigation ends. The shell renders this once.
 */
export function LateTitleAnnouncer({ path }: { path: string }) {
  const [late, setLate] = React.useState<{ path: string; title: string | null }>({ path, title: null })
  React.useEffect(() => {
    const announced = current()
    const unsubscribe = subscribe(() => {
      const title = current()
      setLate({ path, title: title === announced ? null : title })
    })
    return () => { unsubscribe() }
  }, [path])
  return <p role="status" className="sr-only">{late.path === path ? late.title : null}</p>
}

/** True once the page has scrolled past the large title. */
export function useScrolledPast(offset = 56) {
  const subscribeScroll = React.useCallback((callback: () => void) => {
    window.addEventListener("scroll", callback, { passive: true })
    return () => window.removeEventListener("scroll", callback)
  }, [])
  return React.useSyncExternalStore(
    subscribeScroll,
    () => window.scrollY > offset,
    () => false
  )
}
