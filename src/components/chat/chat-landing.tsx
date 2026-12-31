"use client";

import Link from "next/link";
import type { Route } from "next";
import { Bot, Plus } from "lucide-react";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { AgentAvatar, StateChip } from "@/components/a2a/primitives";
import { AGENT_STATUS } from "@/components/agents/agent-status";
import { Conversation } from "@/components/chat/conversation";
import { Page } from "@/components/console/page";
import { cardSurface } from "@/components/patterns/card-surface";
import { ListSkeleton } from "@/components/patterns/collections";
import { Eyebrow, Pill } from "@/components/patterns/status";
import { useSession } from "@/components/session-context";
import { buttonVariants } from "@/components/ui/button";
import { groupConversations } from "@/lib/conversations";
import { ago } from "@/lib/format-time";
import { cn } from "@/lib/utils";
import { agentStatus } from "@/shared/agent-status";
import { advertisedName, agentLabel, useAgentStore, type CatalogAgent } from "@/store/agent-store";
import { useTaskStore } from "@/store/task-store";

/** An agent to talk to. One that cannot be used now says why and leads to its page. */
function AgentCard({ agent }: { agent: CatalogAgent }) {
  const status = agentStatus(agent);
  const { view } = agent;
  const facts = advertisedName(agent) ?? (view?.skills.length ? `${view.skills.length} skill${view.skills.length === 1 ? "" : "s"}` : view && `v${view.version}`);
  return (
    <Link href={(status === "ready" ? `/chat?agent=${agent.id}` : `/agents/${agent.id}`) as Route} className={cn(cardSurface, "flex-row items-center gap-3 p-3 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50")}>
      <AgentAvatar name={agentLabel(agent)} id={agent.id} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{agentLabel(agent)}</span>
        {facts && <span className="block truncate text-xs text-muted-foreground">{facts}</span>}
      </span>
      {status !== "ready" && <Pill tone={AGENT_STATUS[status].tone}>{AGENT_STATUS[status].label}</Pill>}
    </Link>
  );
}

function NoAgents({ readOnly }: { readOnly: boolean }) {
  const admin = useSession().role === "admin";
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-dashed bg-sunken/50 p-4 sm:flex-row sm:items-center sm:p-5">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground"><Bot className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{readOnly ? "You can read conversations, but not start one" : "No agents yet"}</p>
          <p className="text-sm text-muted-foreground">
            {admin ? "Add an agent by its Agent Card URL, then come back to start a chat." : "Sending to an agent needs operate access. An administrator can grant it."}
          </p>
        </div>
      </div>
      {admin && <Link href="/agents" className={cn(buttonVariants({ size: "lg" }), "w-full sm:w-auto")}><Plus /> Add an agent</Link>}
    </div>
  );
}

/** `/chat`: a new chat with `?agent=`, otherwise recent conversations and a way to start one. */
export function ChatLanding({ agentId, viewerId }: { agentId?: string; viewerId: string | undefined }) {
  const tasks = useTaskStore(useShallow((state) => Object.values(state.tasks)));
  const conversations = useMemo(() => groupConversations(tasks), [tasks]);
  const loaded = useTaskStore((state) => state.loaded);
  const agents = useAgentStore((state) => state.agents);
  const agentsStatus = useAgentStore((state) => state.status);
  const agentsError = useAgentStore((state) => state.error);

  if (agentId) return <Conversation key={agentId} agentId={agentId} viewerId={viewerId} />;
  const usable = agents.filter((agent) => agent.canOperate);
  const ready = (agent: CatalogAgent) => agentStatus(agent) === "ready";

  return (
    <Page
      title="Chat"
      size="default"
      description="One conversation can hold many tasks. Pick up where you left off, or start a new one."
    >
      <section className="mb-8 space-y-3">
        <h2><Eyebrow>Start a chat</Eyebrow></h2>
        {agentsStatus === "idle" || agentsStatus === "loading" ? <div role="status" aria-label="Loading agents"><ListSkeleton rows={2} /></div>
          : agentsStatus === "error" ? <p role="alert" className="text-sm text-danger">{agentsError}</p>
          : usable.length === 0 ? <NoAgents readOnly={agents.length > 0} /> : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {[...usable.filter(ready), ...usable.filter((agent) => !ready(agent))].map((agent) => <AgentCard key={agent.id} agent={agent} />)}
            </div>
          )}
      </section>

      <section className="space-y-3">
        <h2><Eyebrow>Recent conversations</Eyebrow></h2>
        {!loaded ? <div role="status" aria-label="Loading conversations"><ListSkeleton rows={3} /></div> : conversations.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {conversations.map((conversation) => {
              const real = conversation.tasks.filter((task) => task.kind !== "message");
              const latest = real.at(-1);
              return (
                <li key={conversation.key}>
                  <Link href={`/chat/${conversation.key}`} className="flex flex-col gap-1 px-4 py-3 outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{conversation.title}</span>
                      {latest && <StateChip state={latest.state} />}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {conversation.agentName} · {real.length} task{real.length === 1 ? "" : "s"} · {ago(conversation.updatedAt)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Page>
  );
}
