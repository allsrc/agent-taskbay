import type { Route } from "next"
import Link from "next/link"
import { ChevronRightIcon } from "lucide-react"
import { cn } from "@/lib/utils"

import { Skeleton } from "@/components/ui/skeleton"

/* ------------------------------------------------------------------ */
/* ListGroup — native-style grouped list (settings, mobile menus)      */
/* ------------------------------------------------------------------ */

export function ListGroup({
  title,
  footer,
  children,
  className,
}: {
  title?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section className={cn("space-y-2", className)}>
      {title && <h3 className="px-1 text-xs font-medium text-muted-foreground">{title}</h3>}
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">{children}</ul>
      {footer && <p className="px-1 text-xs text-muted-foreground">{footer}</p>}
    </section>
  )
}

export function ListItem({
  icon: Icon,
  title,
  description,
  trailing,
  href,
  chevron,
  onClick,
  destructive,
}: {
  icon?: React.ComponentType<{ className?: string }>
  title: React.ReactNode
  description?: React.ReactNode
  /** Value, badge, switch or button on the right. */
  trailing?: React.ReactNode
  href?: Route
  /** Show a disclosure chevron. Defaults to true for links. */
  chevron?: boolean
  onClick?: () => void
  destructive?: boolean
}) {
  const showChevron = chevron ?? Boolean(href)
  const body = (
    <>
      {Icon && (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-sunken text-muted-foreground">
          <Icon className="size-4" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm font-medium", destructive && "text-danger")}>{title}</span>
        {description && <span className="block truncate text-xs text-muted-foreground">{description}</span>}
      </span>
      {trailing && <span className="shrink-0 text-sm text-muted-foreground">{trailing}</span>}
      {showChevron && <ChevronRightIcon className="size-4 shrink-0 text-subtle-foreground" />}
    </>
  )
  const rowClass = "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left"
  const interactive = "pressable transition-colors hover:bg-muted/60 active:bg-muted outline-none focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50"
  return (
    <li>
      {href !== undefined ? (
        <Link href={href} onClick={onClick} transitionTypes={["nav-forward"]} className={cn(rowClass, interactive)}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" onClick={onClick} className={cn(rowClass, interactive)}>
          {body}
        </button>
      ) : (
        <div className={rowClass}>{body}</div>
      )}
    </li>
  )
}

/* ------------------------------------------------------------------ */
/* DataTable — table on desktop, stacked cards on phones               */
/* ------------------------------------------------------------------ */

export type Column<T> = {
  key: string
  header: string
  cell: (row: T) => React.ReactNode
  align?: "left" | "right"
  /** Hide this column inside the mobile card (e.g. redundant IDs). */
  hideOnMobile?: boolean
  /** Use as the card title on mobile. */
  primary?: boolean
  className?: string
}

export function DataTable<T>({
  columns,
  rows,
  rowKey,
  caption,
  className,
}: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  caption?: string
  className?: string
}) {
  const primary = columns.find((c) => c.primary) ?? columns[0]
  return (
    <div className={cn("overflow-hidden rounded-xl border bg-card", className)}>
      {/* Desktop */}
      <table className="hidden w-full text-sm md:table">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b bg-sunken/50 text-xs text-muted-foreground">
            {columns.map((col) => (
              <th key={col.key} scope="col" className={cn("px-4 py-2.5 font-medium", col.align === "right" ? "text-right" : "text-left")}>
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => (
            <tr key={rowKey(row)} className="transition-colors hover:bg-muted/40">
              {columns.map((col) => (
                <td key={col.key} className={cn("px-4 py-3", col.align === "right" && "text-right", col.className)}>
                  {col.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {/* Mobile */}
      <ul className="divide-y md:hidden">
        {rows.map((row) => (
          <li key={rowKey(row)} className="space-y-2 p-4">
            <div className="text-sm font-medium">{primary.cell(row)}</div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              {columns
                .filter((c) => c !== primary && !c.hideOnMobile)
                .map((col) => (
                  <div key={col.key} className="min-w-0">
                    <dt className="text-muted-foreground">{col.header}</dt>
                    <dd className="truncate">{col.cell(row)}</dd>
                  </div>
                ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Skeleton presets                                                    */
/* ------------------------------------------------------------------ */

export function CardSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-4 rounded-xl border bg-card p-5", className)} aria-hidden="true">
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-lg" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      </div>
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-4/5" />
    </div>
  )
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="divide-y rounded-xl border bg-card" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-4 py-3">
          <Skeleton className="size-8 rounded-lg" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  )
}
