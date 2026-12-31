"use client"

import * as React from "react"

/**
 * Subscribes to a media query. Returns `fallback` during SSR and hydration,
 * then the live value — so layouts never mismatch on hydrate.
 */
export function useMediaQuery(query: string, fallback = false) {
  const subscribe = React.useCallback(
    (callback: () => void) => {
      const media = window.matchMedia(query)
      media.addEventListener("change", callback)
      return () => media.removeEventListener("change", callback)
    },
    [query]
  )
  return React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => fallback
  )
}

/** Tailwind `md` (768px) and up: the sidebar shows and overlays are dialogs instead of sheets. */
export function useIsDesktop() {
  return useMediaQuery("(min-width: 768px)", true)
}

/** Tailwind `lg` (1024px) and up: there is room for a second panel beside the screen. False until the page has hydrated. */
export function useIsWide() {
  return useMediaQuery("(min-width: 1024px)")
}
