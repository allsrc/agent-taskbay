"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { auditParams, describeEntry } from "@/lib/audit";
import { formatDateTime } from "@/lib/format-time";
import { usePagedResource } from "@/lib/use-paged-resource";
import type { AuditGroup, AuditPageView } from "@/shared/audit-types";
import { taskTitle } from "@/shared/task-view";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A read-only, newest-first trail. It stays live and loads older pages on request; nothing here can change a record.
 */
export function AuditTrail({ taskId, group = "all", since, until, pageSize = 25 }: {
  taskId?: string; group?: AuditGroup; since?: string; until?: string; pageSize?: number }) {
  const { pages, hasMore, loadMore, loading, loadingMore, error } = usePagedResource<AuditPageView>(`/api/audit?${auditParams({ taskId, group, since, until, limit: pageSize })}`);
  if (loading) return <p role="status" className="text-muted-foreground p-2 text-sm">Loading the audit trail…</p>;
  const names = {
    people: Object.assign({}, ...pages.map((page) => page.people)) as AuditPageView["people"],
    agents: Object.assign({}, ...pages.map((page) => page.agents)) as AuditPageView["agents"],
    viewer: pages[0]?.viewer ?? { userId: "", membershipId: "" },
  };
  const context = Object.assign({}, ...pages.map((page) => page.context)) as AuditPageView["context"];
  const seen = new Set<string>();
  const entries = pages.flatMap((page) => page.entries).filter((entry) => !seen.has(entry.key) && seen.add(entry.key));

  return (
    <div>
      {error && <p role="alert" className="text-danger mb-2 text-sm">{error}</p>}
      {entries.length === 0 && !error && <p className="text-muted-foreground p-2 text-sm">Nothing has been recorded here yet.</p>}
      <ol aria-label="Audit trail" className="flex flex-col">
        {entries.map((entry) => {
          const description = describeEntry(entry, names);
          const task = entry.taskId ? context[entry.taskId] : undefined;
          return (
            <li key={entry.key} className="border-border border-t py-2 first:border-t-0 first:pt-0 last:pb-0" data-kind={entry.kind}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 flex-1 basis-56 text-[13px] break-words">{description.summary}</span>
                <time dateTime={entry.at} title={entry.at} className="text-muted-foreground shrink-0 font-mono text-[11px]">{formatDateTime(entry.at)}</time>
              </div>
              {/* The trail of one task does not repeat which one. */}
              {!taskId && entry.taskId && (
                <p className="text-muted-foreground text-xs break-words">
                  <Link href={`/tasks/${entry.taskId}`} className="text-brand-text underline underline-offset-2">{task ? taskTitle({ title: task.title ?? undefined, messages: [], taskId: task.taskId ?? entry.taskId }, 200) : "Open the task"}</Link>{task ? ` · ${task.agentName}` : ""}
                </p>
              )}
              {description.facts.length > 0 && (
                <details className="mt-1">
                  <summary className="text-brand-text focus-visible:ring-ring/50 w-fit cursor-pointer rounded text-xs outline-none focus-visible:ring-3">Details</summary>
                  <dl className="mt-1 flex flex-col gap-1 text-[12px]">
                    {description.facts.map(([label, value]) => (
                      <div key={label} className={cn("flex gap-3", value.length > 60 && "flex-col gap-0.5")}>
                        <dt className="text-muted-foreground w-28 shrink-0 font-mono text-[11px]">{label}</dt>
                        <dd className="min-w-0 break-words whitespace-pre-wrap">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
            </li>
          );
        })}
      </ol>
      {hasMore && <Button variant="outline" size="sm" className="mt-2" disabled={loadingMore} onClick={loadMore}>{loadingMore && <Loader2 className="animate-spin" />} Show older entries</Button>}
    </div>
  );
}
