"use client";

import { Suspense, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { StateChip } from "@/components/a2a/primitives";
import { ListPane, ListRow, ListStatus, MasterDetail } from "@/components/console/master-detail";
import { FilterChips } from "@/components/patterns/filter-chips";
import { Tag } from "@/components/patterns/status";
import Link from "next/link";
import type { Route } from "next";
import { Lock, MessageSquare, Plus } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useSession } from "@/components/session-context";
import { useAgentStore } from "@/store/agent-store";
import { NativeSelect } from "@/components/ui/native-select";
import { DecisionStatusChip, RiskChip } from "@/components/approvals/badges";
import { expiryLabel } from "@/lib/approvals";
import { askNote, blockNote, inboxHref, inboxQuery, type InboxFilters } from "@/lib/inbox-view";
import { isActiveState } from "@/shared/task-view";
import { relativeTime } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import { dueLabel, isOverdue } from "@/lib/workflow";
import { usePagedResource } from "@/lib/use-paged-resource";
import type { DecisionStatus } from "@/shared/decision-types";
import type { InboxKind, InboxPageView, InboxView } from "@/shared/inbox-types";

const VIEWS: Array<{ id: InboxView; label: string }> = [
  { id: "needs-input", label: "Needs you" }, { id: "assigned", label: "Mine" }, { id: "overdue", label: "Overdue" },
  { id: "active", label: "Active" }, { id: "done", label: "Done" }, { id: "all", label: "All" },
];
const KINDS: Array<{ id: InboxKind | ""; label: string }> = [{ id: "", label: "Everything" }, { id: "task", label: "Tasks" }, { id: "approval", label: "Approvals" }];
const PAGE = 30;

/** The Home list, beside every screen it opens: the overview, a waiting task and an approval. It stays as it is while you go from one to the next. */
export default function HomeLayout({ children }: { children: React.ReactNode }) {
  return <Suspense><HomeShell>{children}</HomeShell></Suspense>;
}

function HomeShell({ children }: { children: React.ReactNode }) {
  const { taskId, decisionId } = useParams<{ taskId?: string; decisionId?: string }>();
  const activeId = decisionId ?? taskId;
  const params = useSearchParams();
  const admin = useSession().role === "admin";
  const agents = useAgentStore((state) => state.agents);
  const agentsStatus = useAgentStore((state) => state.status);
  const noAgents = agentsStatus === "ready" && agents.length === 0;
  const [view, setView] = useState<InboxView>("needs-input");
  const [kind, setKind] = useState<InboxKind | "">("");
  const [risk, setRisk] = useState<InboxFilters["risk"]>("");
  // A link such as /inbox?kind=approval sets the filters, once. The address of an open item has no query, and Back from there leads to
  // the same link again: the filters stay as the person left them.
  const linked = params.toString();
  const [seen, setSeen] = useState("");
  if (linked && linked !== seen) {
    setSeen(linked);
    const linkedView = VIEWS.find((candidate) => candidate.id === params.get("view")), linkedKind = KINDS.find((candidate) => candidate.id === params.get("kind"));
    if (linkedView) setView(linkedView.id);
    if (linkedKind) setKind(linkedKind.id);
  }
  const list = usePagedResource<InboxPageView>(`/api/inbox?${inboxQuery({ view, kind, risk }, PAGE)}`);
  const shown = new Set<string>();
  const items = list.pages.flatMap((page) => page.items).filter((item) => !shown.has(`${item.kind}:${item.id}`) && shown.add(`${item.kind}:${item.id}`));

  return (
    <MasterDetail
      showDetail={Boolean(activeId)}
      list={
        <ListPane
          title="Home"
          controls={
            <div className="space-y-3">
              <FilterChips
                className="md:flex-wrap md:gap-1 md:overflow-x-visible"
                size="sm"
                label="Home view"
                options={VIEWS.map((candidate) => ({ value: candidate.id, label: candidate.label }))}
                value={[view]}
                onValueChange={(next) => setView(next[0] as InboxView)}
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-muted-foreground">Show
                  <NativeSelect value={kind} onChange={(event) => setKind(event.target.value as InboxKind | "")}>
                    {KINDS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </NativeSelect>
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">Risk
                  <NativeSelect value={risk} onChange={(event) => setRisk(event.target.value as InboxFilters["risk"])}>
                    <option value="">Any</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
                  </NativeSelect>
                </label>
              </div>
            </div>
          }
          footer={<><span /><Button variant="ghost" size="sm" onClick={list.refresh}>Refresh</Button></>}
        >
          <ListStatus
            loading={list.loading}
            loadingLabel="Loading what needs you"
            error={list.error}
            onRetry={list.refresh}
            empty={items.length === 0}
            emptyText={view !== "needs-input" ? "Nothing in this view." : noAgents ? (
              <span className="flex flex-col items-start gap-3">
                {admin ? "Connect an agent to get started." : "No agent is shared with you yet. Ask an administrator."} Approvals and questions from agents show up here.
                {admin && <Link href={"/agents?connect=1" as Route} className={buttonVariants({ size: "sm" })}><Plus /> Connect agent</Link>}
              </span>
            ) : (
              <span className="flex flex-col items-start gap-3">
                Nothing needs you right now.
                <Link href={"/chat" as Route} className={buttonVariants({ size: "sm", variant: "outline" })}><MessageSquare /> New chat</Link>
              </span>
            )}
          />
          {items.map((item) => (
            <ListRow key={`${item.kind}:${item.id}`} href={inboxHref(item)} active={activeId === item.id}>
              <div className="flex items-start gap-2">
                {/* What waits for someone else steps back behind what waits for this person. */}
                <span dir="auto" className={cn("min-w-0 flex-1 truncate text-left text-sm", blockNote(item) ? "text-muted-foreground" : "font-medium")}>{item.title}</span>
                {item.kind === "approval" ? <DecisionStatusChip status={item.status as DecisionStatus} /> : <StateChip state={item.status} />}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Tag>{item.kind === "approval" ? "Approval" : "Task"}</Tag>
                {item.risk && <RiskChip risk={item.risk} />}
                <span className="truncate"><bdi>{item.agentName}</bdi> · {relativeTime(item.updatedAt)}</span>
                {item.assigneeName && <span>Assigned to <bdi>{item.assigneeName}</bdi></span>}
                {item.kind === "approval" && item.open && item.expiresAt && (
                  <span className={isOverdue(item.expiresAt) ? "text-danger" : undefined}>{expiryLabel(item.expiresAt)}</span>)}
                {item.kind === "task" && item.dueAt && isActiveState(item.status) && (
                  <span className={isOverdue(item.dueAt) ? "text-danger" : undefined}>{dueLabel(item.dueAt)}</span>)}
                {item.escalationLevel > 0 && <span className="text-info">escalated</span>}
                {askNote(item) && <span className="text-foreground">{askNote(item)}</span>}
                {blockNote(item) && <span className="inline-flex items-center gap-1"><Lock className="size-3 shrink-0" aria-hidden /> {blockNote(item)}</span>}
              </div>
            </ListRow>
          ))}
          {list.hasMore && <div className="p-3"><Button variant="outline" size="sm" className="w-full" onClick={list.loadMore} disabled={list.loadingMore}>{list.loadingMore ? "Loading…" : "Load more"}</Button></div>}
        </ListPane>
      }
    >
      {children}
    </MasterDetail>
  );
}
