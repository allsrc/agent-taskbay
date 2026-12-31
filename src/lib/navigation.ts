import type { Route } from "next"
import type { LucideIcon } from "lucide-react"

export interface NavItem {
  href: Route
  label: string
  /** The label under the icon on the phone tab bar. */
  short: string
  icon: LucideIcon
  /** Primary destinations sit at the top of the sidebar and on the phone tab bar; the rest sit at the bottom. */
  group: "primary" | "account"
  /** Other paths that belong to this destination, so it stays highlighted on them. */
  also?: string[]
  /** Shown only to administrators; the server enforces access regardless. */
  adminOnly?: boolean
}

const matches = (path: string, prefix: string) => (prefix === "/" ? path === "/" : path === prefix || path.startsWith(`${prefix}/`))

/** The destination a path belongs to, so the navigation highlights Work on a chat and Home on an approval. */
export function activeNavItem(nav: NavItem[], path: string) {
  return nav.find((item) => [item.href, ...(item.also ?? [])].some((prefix) => matches(path, prefix)))
}

/** The phone tab bar holds Home, Work and Agents. Everything else opens from "You", which is highlighted on those screens. */
export function phoneTabs(nav: NavItem[], path: string) {
  const tabs = nav.filter((item) => item.group === "primary" && !item.adminOnly)
  const you = nav.filter((item) => !tabs.includes(item))
  return { tabs, you, active: activeNavItem(tabs, path) ?? (activeNavItem(you, path) ? ("you" as const) : undefined) }
}
