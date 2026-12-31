"use client";

import Link from "next/link";
import type { Route } from "next";
import { ArrowRight, KeyRound, LayoutGrid, Users, UsersRound } from "lucide-react";
import { Page } from "@/components/console/page";
import { WhenLoaded } from "@/components/admin/admin-status";
import { cardSurface } from "@/components/patterns/card-surface";
import { overviewCounts, ROLE_HELP, ROLE_ORDER } from "@/lib/admin-access";
import { useKnownAgents } from "@/components/admin/use-known-agents";
import { cn } from "@/lib/utils";
import { agentStatus } from "@/shared/agent-status";

/** What there is, how many of it, and the way to it. */
function Tile({ href, icon: Icon, title, count, unit, text }: { href: string; icon: React.ComponentType<{ className?: string }>; title: string; count: number; unit?: string; text: string }) {
  return (
    <Link href={href as Route} className={cn(cardSurface, "gap-2 p-4 outline-none")}>
      <span className="flex items-center gap-2 text-sm font-medium"><Icon className="size-4 text-brand-text" /> {title}<ArrowRight className="text-muted-foreground ml-auto size-4" /></span>
      <span className="flex items-baseline gap-2"><span className="font-heading text-2xl font-semibold tracking-tight tabular-nums">{count}</span>{unit && <span className="text-sm text-muted-foreground">{unit}</span>}</span>
      <span className="text-sm text-muted-foreground">{text}</span>
    </Link>
  );
}

export default function AdminOverviewPage() {
  const { agents, ids } = useKnownAgents();
  return (
    <Page title="Overview" description="Who is in your organization and which agents they can reach.">
      <WhenLoaded>
        {(view) => {
          const counts = overviewCounts(view, ids);
          const unreachable = agents.filter((agent) => agentStatus(agent) === "unreachable").length;
          return (
            <div className="space-y-6">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Tile href="/admin/people" icon={Users} title="People" count={counts.people} text="Who can sign in, their role and what they can reach." />
                <Tile href="/admin/teams" icon={UsersRound} title="Teams" count={counts.teams} text="Group people so one grant covers them all." />
                <Tile href="/admin/access" icon={KeyRound} title="Agent access" count={counts.grants} unit={counts.grants === 1 ? "grant in effect" : "grants in effect"} text="Who may read or operate an agent or one skill, and its credentials." />
                <Tile href="/agents" icon={LayoutGrid} title="Agents" count={agents.length} unit={unreachable ? `${unreachable} unreachable` : undefined} text="The agents of the organization and whether they answer." />
              </div>
              <section className="space-y-2">
                <h2 className="font-heading text-base font-semibold">Roles</h2>
                <ul className="divide-y rounded-xl border bg-card">
                  {ROLE_ORDER.map((role) => (
                    <li key={role} className="flex items-start gap-3 px-4 py-3 text-sm">
                      <span className="w-20 shrink-0 font-medium capitalize">{role}</span>
                      <span className="min-w-0 flex-1 text-muted-foreground">{ROLE_HELP[role]}</span>
                      <span className="font-mono text-xs text-muted-foreground">{counts.byRole[role]}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          );
        }}
      </WhenLoaded>
    </Page>
  );
}
