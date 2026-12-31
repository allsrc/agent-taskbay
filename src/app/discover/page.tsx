"use client";

import { Suspense } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter, useSearchParams } from "next/navigation";
import { SearchCheck } from "lucide-react";
import { AgentAvatar, EmptyState } from "@/components/a2a/primitives";
import { AgentProblem } from "@/components/agents/agent-status";
import { BrowseTasksPanel } from "@/components/agents/browse-tasks-panel";
import { useAgentCheck } from "@/components/agents/use-agent-check";
import { Page, PageMessage } from "@/components/console/page";
import { Callout } from "@/components/patterns/data-display";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { DiscoveryStatusView } from "@/lib/browse-tasks";
import { useServerResource } from "@/lib/use-server-resource";
import { agentStatus } from "@/shared/agent-status";
import { agentLabel, agentOptionLabel, useAgentStore, type CatalogAgent } from "@/store/agent-store";

function Browse({ agent }: { agent: CatalogAgent }) {
  const discovery = useServerResource<DiscoveryStatusView>(`/api/agents/${agent.id}/discovery`);
  const { checking, failure, check } = useAgentCheck(agent.id);
  if (agentStatus(agent) !== "ready") return <AgentProblem agent={agent} checking={checking} failure={failure} onCheck={() => void check()} />;
  if (discovery.loading) return <PageMessage>Checking what this agent allows…</PageMessage>;
  if (!discovery.data) return <Callout tone="danger" title="Could not check what this agent allows" action={<Button size="sm" variant="outline" onClick={discovery.refresh}>Retry</Button>}>{discovery.error}</Callout>;
  if (!discovery.data.canBrowse) {
    return (
      <Callout tone="warning" title="You can't browse this agent's tasks"
        action={<Link href={`/agents/${agent.id}` as Route} className={buttonVariants({ variant: "outline", size: "sm" })}>Open agent</Link>}>
        {discovery.data.effectiveMode === "off" ? "Task discovery is off for this agent. An administrator can turn it on in the agent's settings." : "Browsing needs an operator or administrator with access to the whole agent, not one skill."}
      </Callout>
    );
  }
  return <BrowseTasksPanel agentId={agent.id} tenants={agent.connection?.tenants ?? []} />;
}

function Find() {
  const router = useRouter();
  const params = useSearchParams();
  const agents = useAgentStore((state) => state.agents);
  const status = useAgentStore((state) => state.status);
  const error = useAgentStore((state) => state.error);
  const refresh = useAgentStore((state) => state.refresh);
  const wanted = params.get("agent");
  // An agent that a link names is shown even when it cannot be read, with the reason.
  const choices = agents.filter((agent) => agent.id === wanted || agentStatus(agent) === "ready");
  const selected = choices.find((agent) => agent.id === wanted) ?? choices[0];
  const loading = agents.length === 0 ? status === "idle" || status === "loading" : !selected && agents.some((agent) => agent.checking);

  return (
    <Page
      size="wide"
      title="Find tasks"
      description="Read the task list straight from an agent to find work another system started. Nothing is stored until you track a task, and then it joins Work, and Home when it needs you."
    >
      {loading ? <PageMessage>Loading agents…</PageMessage> : status === "error" ? (
        <Callout tone="danger" title="The agents could not be loaded" action={<Button size="sm" variant="outline" onClick={() => void refresh()}>Retry</Button>}>{error}</Callout>
      ) : !selected ? (
        <EmptyState icon={SearchCheck} title="No agent can be read now" action={<Link href={"/agents" as Route} className={buttonVariants()}>Go to agents</Link>}>
          {agents.length ? "Agents shows what is wrong with each one." : "Connect an agent first, then come back to find the tasks it already has."}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <div className="flex max-w-sm items-center gap-3 text-sm">
            <AgentAvatar name={agentLabel(selected)} id={selected.id} />
            <NativeSelect value={selected.id} aria-label="Agent" onChange={(event) => router.replace(`/discover?agent=${encodeURIComponent(event.target.value)}` as Route)}>
              {choices.map((agent) => <option key={agent.id} value={agent.id}>{agentOptionLabel(agent, agentLabel(agent))}</option>)}
            </NativeSelect>
          </div>
          <Browse key={selected.id} agent={selected} />
        </div>
      )}
    </Page>
  );
}

export default function DiscoverPage() {
  return <Suspense fallback={<PageMessage>Loading…</PageMessage>}><Find /></Suspense>;
}
