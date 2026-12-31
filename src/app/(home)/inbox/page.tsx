"use client";

import { useMemo } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useShallow } from "zustand/react/shallow";
import { MessageSquare, Plus } from "lucide-react";
import { AgentAvatar, StateChip } from "@/components/a2a/primitives";
import { AgentStatusDot } from "@/components/agents/agent-status";
import { AgentsIllustration, InboxClearIllustration } from "@/components/illustrations/empty-illustrations";
import { ListSkeleton } from "@/components/patterns/collections";
import { Panel } from "@/components/patterns/layout";
import { useSession } from "@/components/session-context";
import { buttonVariants } from "@/components/ui/button";
import { groupConversations } from "@/lib/conversations";
import { relativeTime } from "@/lib/format-time";
import { unreadLabel } from "@/lib/notification-view";
import { useServerResource } from "@/lib/use-server-resource";
import type { InboxPageView } from "@/shared/inbox-types";
import { agentStatus } from "@/shared/agent-status";
import { agentLabel, useAgentStore } from "@/store/agent-store";
import { useTaskStore } from "@/store/task-store";
import { cn } from "@/lib/utils";

const STEPS = [
  { title: "Connect an agent", text: "Paste its Agent Card URL.", others: "An administrator adds agents and gives you access.", href: "/agents?connect=1", cta: "Connect agent", icon: Plus },
  { title: "Give it work", text: "Start a chat and ask it to do something.", href: "/chat", cta: "New chat", icon: MessageSquare },
  { title: "Decide what needs you", text: "Approvals and questions from agents show up here, on Home." },
];

/**
 * Home with nothing selected: how to start on an empty console, otherwise where you left off.
 * The queue of what needs you is the list beside it.
 */
export default function HomeOverview() {
  const admin = useSession().role === "admin";
  const agents = useAgentStore((state) => state.agents);
  const agentsStatus = useAgentStore((state) => state.status);
  const agentsError = useAgentStore((state) => state.error);
  const tasks = useTaskStore(useShallow((state) => Object.values(state.tasks)));
  const tasksLoaded = useTaskStore((state) => state.loaded);
  const needs = useServerResource<InboxPageView>("/api/inbox?view=needs-input&limit=100");
  const conversations = useMemo(() => groupConversations(tasks).slice(0, 5), [tasks]);
  const loadingAgents = agentsStatus === "idle" || agentsStatus === "loading";
  const listed = needs.data?.items ?? [];
  const waiting = listed.filter((item) => item.needsYou).length;
  const others = listed.length - waiting;
  const clear = needs.data !== undefined && waiting === 0;

  if (agentsStatus === "ready" && agents.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 md:p-10">
        <div className="w-full max-w-md">
          <AgentsIllustration className="mx-auto" />
          <h2 className="mt-5 text-center font-heading text-lg font-semibold">Get started in three steps</h2>
          <ol className="mt-5 space-y-4">
            {STEPS.map((step, index) => (
              <li key={step.title} className="flex items-start gap-3">
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-sunken text-[11px] text-muted-foreground tabular-nums">{index + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{step.title}</div>
                  <div className="text-sm text-muted-foreground">{(!admin && step.others) || step.text}</div>
                </div>
                {step.href && step.icon && (admin || !step.others) && (
                  <Link href={step.href as Route} className={buttonVariants({ variant: index === 0 ? "default" : "outline", size: "sm" })}><step.icon /> {step.cta}</Link>
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-6 md:p-10">
      <div className="flex flex-col items-center text-center">
        {/* Without an answer nothing is said about what waits. The list beside this says what went wrong. */}
        {clear && <InboxClearIllustration />}
        <h2 className={cn("font-heading font-semibold", clear ? "mt-5 text-lg" : "text-base")}>
          {needs.loading ? "Loading…" : !needs.data ? "What needs you could not be loaded" : clear ? "You're all caught up" : waiting === 1 ? "1 item needs you" : `${unreadLabel(waiting)} items need you`}
        </h2>
        <p className="mt-1 max-w-sm text-sm text-balance text-muted-foreground">
          {!needs.data ? null : clear ? others > 0 ? `${others === 1 ? "The item in the list waits" : `The ${others} items in the list wait`} for someone else. New questions from agents appear there too.`
            : "Nothing is waiting for you. New approvals and questions from agents appear in the list." : "Pick one from the list to decide it or to answer the agent."}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Panel
          title="Recent conversations"
          action={<Link href={"/tasks" as Route} className={buttonVariants({ variant: "ghost", size: "sm" })}>All work</Link>}
          bodyClassName="p-0 sm:p-0"
        >
          {!tasksLoaded ? (
            <div className="p-4" role="status" aria-label="Loading"><ListSkeleton rows={3} /></div>
          ) : conversations.length === 0 ? (
            <div className="flex flex-col items-start gap-3 px-4 py-5">
              <p className="text-sm text-muted-foreground">No conversations yet.</p>
              <Link href={"/chat" as Route} className={buttonVariants({ size: "sm" })}><MessageSquare /> New chat</Link>
            </div>
          ) : (
            <ul className="divide-y">
              {conversations.map((conversation) => {
                const real = conversation.tasks.filter((task) => task.kind !== "message");
                const latest = real.at(-1);
                return (
                  <li key={conversation.key}>
                    <Link href={`/chat/${conversation.key}` as Route} className="flex flex-col gap-1 px-4 py-3 transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50">
                      <span className="flex items-start gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{conversation.title}</span>
                        {latest && <StateChip state={latest.state} />}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {conversation.agentName} · {relativeTime(conversation.updatedAt)}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel
          title="Agents"
          action={<Link href={"/agents" as Route} className={buttonVariants({ variant: "ghost", size: "sm" })}>Manage</Link>}
          bodyClassName="p-0 sm:p-0"
        >
          {loadingAgents ? (
            <div className="p-4" role="status" aria-label="Loading"><ListSkeleton rows={2} /></div>
          ) : agents.length === 0 ? (
            <p role="alert" className="px-4 py-5 text-sm text-danger">{agentsError ?? "The agents could not be loaded."}</p>
          ) : (
            <ul className="divide-y">
              {agents.slice(0, 6).map((agent) => {
                const usable = agentStatus(agent) === "ready" && agent.canOperate;
                return (
                  <li key={agent.id}>
                    <Link href={(usable ? `/chat?agent=${agent.id}` : `/agents/${agent.id}`) as Route} className="flex items-center gap-3 px-4 py-2.5 transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50" title={usable ? "Start a chat" : "Open the agent"}>
                      <AgentAvatar name={agentLabel(agent)} id={agent.id} size="sm" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{agentLabel(agent)}</span>
                      <AgentStatusDot agent={agent} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
