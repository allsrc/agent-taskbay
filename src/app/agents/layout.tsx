"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { Route } from "next";
import { Plus, Search } from "lucide-react";
import { AgentAvatar } from "@/components/a2a/primitives";
import { AGENT_STATUS, AgentStatusDot } from "@/components/agents/agent-status";
import { ConnectAgentDialog } from "@/components/agents/connect-agent-dialog";
import { ListPane, ListRow, ListStatus, MasterDetail } from "@/components/console/master-detail";
import { toneText } from "@/components/patterns/status";
import { useSession } from "@/components/session-context";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "@/lib/utils";
import { agentStatus } from "@/shared/agent-status";
import { advertisedName, agentLabel, hostOf, useAgentStore, type CatalogAgent } from "@/store/agent-store";

export default function AgentsLayout({ children }: { children: React.ReactNode }) {
  return <Suspense><AgentsShell>{children}</AgentsShell></Suspense>;
}

function AgentsShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const params = useSearchParams();
  const admin = useSession().role === "admin";
  const agents = useAgentStore((state) => state.agents);
  const status = useAgentStore((state) => state.status);
  const error = useAgentStore((state) => state.error);
  const refresh = useAgentStore((state) => state.refresh);
  const [query, setQuery] = useState("");
  const [connectOpen, setConnectOpen] = useState(false);
  // /agents?connect=1 (from Home's first step) opens the connect dialog straight away.
  const askedToConnect = params.get("connect") === "1";
  // Closes at once, not when the address has changed.
  const [dismissed, setDismissed] = useState(false);
  const setDialogOpen = (open: boolean) => {
    setConnectOpen(open);
    setDismissed(!open);
    if (!open && askedToConnect) router.replace("/agents");
  };
  /** A chat with an agent that can answer, else its page, which says what is wrong. */
  const openAgent = (agentId: string) => {
    const agent = useAgentStore.getState().agents.find((item) => item.id === agentId);
    router.push((agent && agentStatus(agent) === "ready" ? `/chat?agent=${agentId}` : `/agents/${agentId}`) as Route);
  };
  const activeId = pathname.split("/")[2];
  const search = query.trim();
  const needle = search.toLowerCase();
  const visible = agents.filter((agent) => {
    if (!needle) return true;
    const view = agent.view;
    return [agent.nickname, view?.name, agent.cardName, view?.description, ...(view?.skills.map((skill) => skill.name) ?? []), agent.cardUrl]
      .filter(Boolean)
      .some((text) => String(text).toLowerCase().includes(needle));
  });

  return (
    <>
      <MasterDetail
        showDetail={Boolean(activeId)}
        list={
          <ListPane
            title="Agents"
            actions={admin && <Button size="sm" onClick={() => setConnectOpen(true)}><Plus /> Add agent</Button>}
            controls={
              <InputGroup>
                <InputGroupAddon><Search /></InputGroupAddon>
                <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search agents or skills…" aria-label="Search agents" />
              </InputGroup>
            }
          >
            <ListStatus
              loading={(status === "idle" || status === "loading") && !agents.length}
              loadingLabel="Loading agents"
              error={error && (agents.length ? `This list may be out of date. ${error}` : `The agents could not be loaded. ${error}`)}
              onRetry={() => void refresh()}
              empty={status === "ready" && !visible.length}
              emptyText={agents.length ? <>No agent matches “{search}”. The search covers names, descriptions, skills and addresses.</>
                : admin ? (
                  <span className="flex flex-col items-start gap-3">
                    No agents yet. Connect one by pasting its Agent Card URL.
                    <Button size="sm" onClick={() => setConnectOpen(true)}><Plus /> Connect agent</Button>
                  </span>
                ) : "No agents yet. An administrator gives you access to the agents you need."}
            />
            {visible.map((agent) => <AgentRow key={agent.id} agent={agent} active={activeId === agent.id} />)}
          </ListPane>
        }
      >
        {children}
      </MasterDetail>
      {admin && <ConnectAgentDialog open={connectOpen || (askedToConnect && !dismissed)} onOpenChange={setDialogOpen} onConnected={openAgent} />}
    </>
  );
}

function AgentRow({ agent, active }: { agent: CatalogAgent; active: boolean }) {
  const status = agentStatus(agent);
  const name = agentLabel(agent);
  const host = hostOf(agent.cardUrl);
  return (
    <ListRow href={`/agents/${agent.id}`} active={active} className="flex-row items-center gap-3">
      <AgentAvatar name={name} id={agent.id} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{name}</div>
        {advertisedName(agent) && <div className="truncate text-[11px] text-muted-foreground" title="Name on the agent's card">{advertisedName(agent)}</div>}
        <div className="truncate font-mono text-[11px] text-muted-foreground">
          {status === "ready" && agent.view ? `v${agent.view.version} · ${agent.view.security[0] ?? "no auth"}`
            : <span className={cn(toneText[AGENT_STATUS[status].tone])}>{AGENT_STATUS[status].label}</span>}
        </div>
        {name !== host && <div className="truncate font-mono text-[11px] text-muted-foreground" title={agent.cardUrl}>{host}</div>}
      </div>
      <AgentStatusDot agent={agent} />
    </ListRow>
  );
}
