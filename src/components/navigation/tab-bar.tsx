"use client"

import type { Route } from "next"
import Link from "next/link"
import type { LucideIcon } from "lucide-react"
import { cn } from "@/lib/utils"

export type TabBarItem = {
  title: string
  icon: LucideIcon
  /** The screen that is open belongs to this tab. */
  active: boolean
  /** A count (or `true` for a dot) shown on the icon, for unread or pending items. */
  badge?: number | boolean
  /** What a count counts, read after the number: "items need you". */
  badgeLabel?: string
} & ({ href: Route; onSelect?: undefined } | { href?: undefined; /** Opens a sheet instead of a screen. */ onSelect: () => void })

/** Native-style bottom tab bar for phones. */
export function TabBar({ items, className }: { items: TabBarItem[]; className?: string }) {
  return (
    <nav
      aria-label="Primary"
      data-chrome
      style={{ viewTransitionName: "tab-bar" }}
      className={cn("fixed inset-x-0 bottom-0 z-40 border-t bg-background/90 pb-safe backdrop-blur-xl backdrop-saturate-150 md:hidden", className)}
    >
      <Tabs items={items} />
    </nav>
  )
}

function Tabs({ items }: { items: TabBarItem[] }) {
  return (
    <ul className="grid" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((item) => {
        const { active } = item
        const inner = (
          <>
            <span
              className={cn(
                "relative flex h-7 w-14 items-center justify-center rounded-full transition-colors duration-200",
                active && "bg-muted"
              )}
            >
              <item.icon className={cn("size-[19px] transition-transform", active && "scale-105")} strokeWidth={active ? 2.25 : 2} />
              {item.badge ? (
                <span
                  role="img"
                  className={cn(
                    "absolute top-0 flex items-center justify-center rounded-full bg-brand-strong font-mono text-[10px] leading-none font-semibold text-brand-foreground",
                    // A count grows to the right, so it never covers the icon.
                    item.badge === true ? "right-3 size-2" : "left-[calc(50%+4px)] h-4 min-w-4 px-1"
                  )}
                  aria-label={typeof item.badge === "number" ? `${item.badge} ${item.badgeLabel ?? "new"}` : "New"}
                >
                  {typeof item.badge === "number" ? (item.badge > 99 ? "99+" : item.badge) : null}
                </span>
              ) : null}
            </span>
            <span className={cn("text-[11px] leading-none", active ? "font-medium text-foreground" : "")}>{item.title}</span>
          </>
        )
        const cls = cn(
          "flex h-[3.75rem] w-full flex-col items-center justify-center gap-1 text-muted-foreground outline-none transition-colors active:text-foreground focus-visible:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
          active && "text-foreground"
        )
        return (
          <li key={item.title}>
            {item.href !== undefined ? (
              <Link href={item.href} aria-current={active ? "page" : undefined} className={cls}>
                {inner}
              </Link>
            ) : (
              <button type="button" onClick={item.onSelect} aria-haspopup="dialog" aria-current={active ? "true" : undefined} className={cls}>
                {inner}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
}
