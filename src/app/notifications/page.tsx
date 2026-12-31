"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { Bell, CheckCheck, Loader2 } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { Page } from "@/components/console/page";
import { ListSkeleton } from "@/components/patterns/collections";
import { Callout } from "@/components/patterns/data-display";
import { FilterChips } from "@/components/patterns/filter-chips";
import { Pill, StatusDot } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-fetch";
import { KIND_LABEL, NOTIFICATIONS_CHANGED, askOf, safeLink } from "@/lib/notification-view";
import { ago } from "@/lib/format-time";
import { usePagedResource } from "@/lib/use-paged-resource";
import type { InboxPage } from "@/shared/notification-types";
import { cn } from "@/lib/utils";

const PAGE = 30;

/** The signed-in member's own notifications, kept on the server; read marks follow the person, not the browser. */
export default function NotificationsPage() {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const list = usePagedResource<InboxPage>(`/api/notifications?limit=${PAGE}${unreadOnly ? "&unread=true" : ""}`);
  const [problem, setProblem] = useState<string | null>(null);
  const seen = new Set<string>();
  const items = list.pages.flatMap((page) => page.items).filter((item) => !seen.has(item.id) && seen.add(item.id));
  const unread = list.pages[0]?.unread ?? 0;
  const error = problem ?? list.error;

  async function mark(body: { ids: string[] } | { all: true }) {
    try {
      await apiFetch("/api/notifications/read", { json: body });
      setProblem(null);
    } catch (cause) { setProblem(cause instanceof Error ? cause.message : "Could not save the read mark."); }
    finally { list.refresh(); window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED)); }
  }

  return (
    <Page
      size="narrow"
      title="Notifications"
      description="Your own notifications about approvals and tasks you are responsible for. They are kept for you on the server, so read marks follow you across browsers."
      actions={<Button variant="outline" disabled={unread === 0} onClick={() => void mark({ all: true })}><CheckCheck /> Mark all read</Button>}
      headerChildren={
        <FilterChips
          label="Filter notifications"
          className="pt-1"
          options={[{ value: "all", label: "All" }, { value: "unread", label: "Unread", count: unread > 0 ? unread : undefined }]}
          value={[unreadOnly ? "unread" : "all"]}
          onValueChange={(next) => setUnreadOnly(next[0] === "unread")}
        />
      }
    >
      {error && (
        <Callout tone="danger" className="mb-4" action={<Button size="sm" variant="outline" onClick={() => { setProblem(null); list.refresh(); }}>Try again</Button>}>{error}</Callout>
      )}
      {list.loading ? <div role="status" aria-label="Loading notifications"><ListSkeleton rows={5} /></div> : items.length === 0 ? (
        <div className="flex"><EmptyState icon={Bell} title={unreadOnly ? "Nothing unread" : "All quiet"}>
          Approvals that need you, tasks assigned or escalated to you, and tasks that need input will appear here.
        </EmptyState></div>
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label="Notifications">
          {items.map((item) => {
            const ask = askOf(item);
            return (
              <li key={item.id}>
                <Link href={safeLink(item.link) as Route} onClick={() => { if (!item.readAt) void mark({ ids: [item.id] }); }} data-kind={item.kind} data-unread={item.readAt ? "false" : "true"}
                  className={cn("flex w-full items-start gap-3 px-4 py-3.5 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50", !item.readAt && "bg-brand-soft/40")}>
                  <span className="mt-1.5 flex size-2 shrink-0 justify-center">{!item.readAt && <><StatusDot tone="brand" /><span className="sr-only">Unread</span></>}</span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn("min-w-0 text-sm break-words", item.readAt ? "font-normal" : "font-medium")}>{item.title}</span>
                      {ask && <Pill tone={ask === "action" ? "warning" : "neutral"}>{ask === "action" ? "To do" : "Done"}</Pill>}
                    </div>
                    <div className="text-sm break-words text-muted-foreground">{item.body}</div>
                    <div className="text-xs text-subtle-foreground">{KIND_LABEL[item.kind]} · {ago(item.createdAt)}</div>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {list.hasMore && <Button variant="outline" className="mt-4" disabled={list.loadingMore} onClick={list.loadMore}>{list.loadingMore && <Loader2 className="animate-spin" />} Show older notifications</Button>}
    </Page>
  );
}
