"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { Callout } from "@/components/patterns/data-display";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { SkipLink } from "@/components/navigation/skip-link";
import { ListSkeleton } from "@/components/patterns/collections";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A row says that it was opened with the keyboard. */
const OpenedByKeyboard = createContext<() => void>(() => undefined);

/**
 * A list with a detail pane. From `md` up both show side by side and scroll independently. On a phone only one
 * shows at a time: the list, or the open item (the mobile top bar supplies the back button).
 * With the keyboard the focus follows into the item that was opened, past the rest of the list, and a button leads back.
 */
export function MasterDetail({ list, children, showDetail }: { list: React.ReactNode; children: React.ReactNode; showDetail: boolean }) {
  const path = usePathname();
  const rows = useRef<HTMLElement>(null), detail = useRef<HTMLElement>(null);
  const follow = useRef(false);
  useEffect(() => {
    if (follow.current) detail.current?.focus({ preventScroll: true });
    follow.current = false;
  }, [path]);
  return (
    <div className="flex flex-1 md:min-h-0">
      <section
        ref={rows}
        aria-label="List"
        className={cn("w-full flex-col bg-background md:flex md:min-h-0 md:w-72 md:shrink-0 md:border-r lg:w-80 xl:w-96", showDetail ? "hidden" : "flex")}
      >
        <OpenedByKeyboard value={() => { follow.current = true; }}>{list}</OpenedByKeyboard>
      </section>
      <section ref={detail} tabIndex={-1} aria-label="Detail" className={cn("relative min-w-0 flex-1 flex-col outline-none md:flex md:min-h-0", showDetail ? "flex" : "hidden")}>
        {showDetail && <SkipLink className="hidden md:block" onSkip={() => rows.current?.querySelector<HTMLElement>("[aria-current=true]")?.focus()}>Back to the list</SkipLink>}
        {children}
      </section>
    </div>
  );
}

/** The list half: title, optional controls (filters), scrolling body and optional footer. */
export function ListPane({
  title,
  description,
  actions,
  controls,
  footer,
  children,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
  controls?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <>
      <ScreenTitle title={title} level="list" />
      <header className="shrink-0 space-y-3 px-4 pt-5 pb-3 md:pt-6">
        <div className="flex items-center gap-2">
          <h1 className="min-w-0 flex-1 font-heading text-xl font-semibold tracking-tight">{title}</h1>
          {actions}
        </div>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
        {controls}
      </header>
      <div className="relative border-t md:min-h-0 md:flex-1 md:overflow-auto">{children}</div>
      {footer && <footer className="flex shrink-0 items-center justify-between gap-2 border-t px-4 py-2.5 text-sm">{footer}</footer>}
    </>
  );
}

/** One row of a list. `active` marks the open item. */
export function ListRow({ href, active, children, className }: { href: string; active?: boolean; children: React.ReactNode; className?: string }) {
  const row = useRef<HTMLAnchorElement>(null);
  // An item opened from a link or a notification may be far down the list. One that was clicked is in view, so nothing moves.
  useEffect(() => { if (active) row.current?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  const openedByKeyboard = useContext(OpenedByKeyboard);
  return (
    <Link
      ref={row}
      // A click that no pointer made.
      onClick={(event) => { if (event.detail === 0 && !active) openedByKeyboard(); }}
      href={href as Route}
      transitionTypes={["nav-forward"]}
      aria-current={active ? "true" : undefined}
      className={cn(
        "relative flex flex-col gap-1.5 border-b px-4 py-3 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50",
        active && "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-brand",
        className,
      )}
    >
      {children}
    </Link>
  );
}

/** Loading, error and empty states for a list body. Renders nothing while there are rows. */
export function ListStatus({
  loading,
  error,
  empty,
  onRetry,
  emptyText,
  loadingLabel,
}: {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  onRetry?: () => void;
  emptyText?: React.ReactNode;
  loadingLabel: string;
}) {
  return (
    <>
      {loading && (
        <div role="status" aria-label={loadingLabel} className="p-4">
          <ListSkeleton rows={4} />
        </div>
      )}
      {error && (
        <div className="p-4">
          <Callout tone="danger" action={onRetry && <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}>
            {error}
          </Callout>
        </div>
      )}
      {!loading && !error && empty && <p className="p-4 text-sm text-muted-foreground">{emptyText}</p>}
    </>
  );
}
