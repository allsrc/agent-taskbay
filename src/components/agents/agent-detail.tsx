"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { Loader2, MessageSquare, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Chip, InfoCard } from "@/components/a2a/primitives";
import { Page } from "@/components/console/page";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Callout } from "@/components/patterns/data-display";
import { DefinitionList } from "@/components/patterns/layout";
import { Eyebrow, Pill } from "@/components/patterns/status";
import { useSession } from "@/components/session-context";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch } from "@/lib/api-fetch";
import type { DiscoveryStatusView } from "@/lib/browse-tasks";
import { useServerResource } from "@/lib/use-server-resource";
import { agentStatus } from "@/shared/agent-status";
import { mergeExtendedSkills } from "@/shared/extended-card";
import { advertisedName, agentLabel, useAgentStore, type CatalogAgent } from "@/store/agent-store";
import { AgentNicknameCard } from "./agent-nickname-card";
import { accessNeeded, AgentProblem, AgentStatusPill } from "./agent-status";
import { ApprovalsSection } from "./approvals-section";
import { ConnectionCard } from "./connection-card";
import { ExtendedCardRow } from "./extended-card-row";
import { RequiredExtensionsNotice } from "./required-extensions-notice";
import { StreamReplayCard } from "./stream-replay-card";
import { TaskDiscoveryCard } from "./task-discovery-card";
import { useAgentCheck } from "./use-agent-check";

/** One agent: whether it can be used, what its card says and, for administrators, its settings. */
export function AgentDetail({ agent }: { agent: CatalogAgent }) {
  const router = useRouter();
  const refresh = useAgentStore((state) => state.refresh);
  const admin = useSession().role === "admin";
  const [removing, setRemoving] = useState(false);
  const { confirm, dialog } = useConfirm();
  const discovery = useServerResource<DiscoveryStatusView>(`/api/agents/${agent.id}/discovery`);
  const { checking, failure, check } = useAgentCheck(agent.id);

  const view = agent.view;
  const ready = agentStatus(agent) === "ready";
  const skills = view ? mergeExtendedSkills(view.skills, agent.extendedCard) : [];

  async function remove() {
    if (!await confirm({ title: "Remove this agent from the catalog?", description: "Its tasks and audit history stay. You can connect it again later.", confirmLabel: "Remove agent", destructive: true })) return;
    setRemoving(true);
    try {
      await apiFetch(`/api/agents/${agent.id}`, { method: "DELETE" });
      toast.success("Agent removed");
      router.push("/agents");
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to remove the agent.");
      setRemoving(false);
    }
  }

  return (
    <Page
      detail
      size="wide"
      title={agentLabel(agent)}
      description={view ? [advertisedName(agent) && `Card name: ${advertisedName(agent)}`, view.description].filter(Boolean).join(" · ") : <span className="font-mono text-xs break-all">{agent.cardUrl}</span>}
      eyebrow={<AgentStatusPill agent={agent} />}
      actions={
        <>
          {ready && agent.canOperate && <Link href={`/chat?agent=${agent.id}`} className={buttonVariants()}><MessageSquare /> Start chat</Link>}
          {ready && (
            <Button variant="outline" disabled={checking} onClick={async () => { if (await check()) toast.success("Agent Card refreshed"); }}>
              {checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Refresh Agent Card
            </Button>
          )}
          {admin && agent.source === "managed" && (
            <Button variant="outline" onClick={remove} disabled={removing}>
              {removing ? <Loader2 className="animate-spin" /> : <Trash2 />} Remove
            </Button>
          )}
        </>
      }
    >
      {dialog}
      {view && !agent.canOperate && <Callout tone="neutral" className="mb-4" title="You cannot send to this agent">{accessNeeded(agent)}</Callout>}
      <AgentProblem agent={agent} checking={checking} failure={failure} onCheck={() => void check()} showsCard className="mb-4" />
      {view && agent.extensions && (
        <div className="mb-4 empty:hidden">
          <RequiredExtensionsNotice agentId={agent.id} unsupported={agent.extensions.unsupportedRequired} override={agent.extensions.override} admin={admin} onChanged={refresh} />
        </div>
      )}
      {/* What the agent can do comes first, then how Taskbay reaches it, then what an administrator can change. */}
      <div className="grid gap-4 xl:grid-cols-2 xl:items-start">
        {view && (
          <div className="min-w-0 space-y-4">
            <InfoCard label="Skills">
              {skills.length === 0 && <p className="text-sm text-muted-foreground">No skills advertised.</p>}
              <ul className="divide-y">
                {skills.map((skill) => (
                  <li key={skill.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-medium">{skill.name}{skill.authenticated && <Pill tone="info">Authenticated</Pill>}</div>
                    <div className="text-sm text-muted-foreground">{skill.description}</div>
                  </li>
                ))}
              </ul>
            </InfoCard>
            <InfoCard label="Capabilities">
              <ul className="divide-y">
                {[
                  ["Streaming", view.streaming],
                  ["Push notifications", view.pushNotifications],
                ].map(([key, on]) => (
                  <li key={String(key)} className="flex items-center justify-between py-2 text-sm first:pt-0 last:pb-0">
                    <span>{String(key)}</span>
                    <Pill tone={on ? "success" : "neutral"}>{on ? "Yes" : "No"}</Pill>
                  </li>
                ))}
                <ExtendedCardRow agentId={agent.id} advertised={view.extendedCard} admin={admin}
                  card={agent.extendedCard} onChanged={refresh} />
              </ul>
              {agent.extendedCard && <p className="mt-3 text-sm text-muted-foreground">
                Authenticated capabilities: streaming {agent.extendedCard.capabilities.streaming ? "yes" : "no"}, push notifications {agent.extendedCard.capabilities.pushNotifications ? "yes" : "no"}. Used for display only.
              </p>}
              {view.extensions.length > 0 && (
                <div className="mt-4 space-y-1.5">
                  <Eyebrow>Extensions</Eyebrow>
                  {view.extensions.map((uri) => (
                    <span key={uri} className="block font-mono text-xs break-all text-muted-foreground">{uri}</span>
                  ))}
                </div>
              )}
            </InfoCard>
            <InfoCard label="Security">
              <DefinitionList
                items={[
                  { label: "Card signature", value: agent.trust ?? "unknown" },
                  { label: "Authentication", value: view.security.length ? view.security.join(", ") : "None advertised" },
                ]}
              />
              <div className="mt-4 space-y-1.5">
                <Eyebrow>Default input modes</Eyebrow>
                <div className="flex flex-wrap gap-1.5">{view.inputModes.map((mode) => <Chip key={mode}>{mode}</Chip>)}</div>
              </div>
              <div className="mt-4 space-y-1.5">
                <Eyebrow>Default output modes</Eyebrow>
                <div className="flex flex-wrap gap-1.5">{view.outputModes.map((mode) => <Chip key={mode}>{mode}</Chip>)}</div>
              </div>
            </InfoCard>
          </div>
        )}
        <div className="min-w-0 space-y-4">
          {view && agent.connection && <ConnectionCard connection={agent.connection} bindings={view.bindings} />}
          {view && discovery.data && <TaskDiscoveryCard agentId={agent.id} status={discovery.data} admin={admin} onChanged={discovery.refresh} onBrowse={ready ? () => router.push(`/discover?agent=${agent.id}` as Route) : undefined} />}
          {view && discovery.error && !discovery.data && <InfoCard label="Task discovery"><p role="alert" className="text-sm text-danger">{discovery.error}</p></InfoCard>}
          {view && discovery.loading && !discovery.data && <InfoCard label="Task discovery"><div role="status" aria-label="Loading task discovery" className="space-y-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-4/5" /></div></InfoCard>}
          {(admin || agent.canOperate) && <ApprovalsSection agentId={agent.id} />}
          {admin && <AgentNicknameCard agentId={agent.id} nickname={agent.nickname} cardName={agent.cardName} onChanged={refresh} />}
          {admin && view?.streaming && <StreamReplayCard agentId={agent.id} enabled={agent.streamReplaysChunks ?? false} onChanged={refresh} />}
        </div>
      </div>
    </Page>
  );
}
