"use client";

import { use } from "react";
import Link from "next/link";
import { CloudOff, Trash2 } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { AgentDetail } from "@/components/agents/agent-detail";
import { PageMessage } from "@/components/console/page";
import { Button, buttonVariants } from "@/components/ui/button";
import { useAgentStore } from "@/store/agent-store";

export default function AgentDetailPage({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = use(params);
  const agent = useAgentStore((state) => state.agents.find((item) => item.id === agentId));
  const { status, error, refresh } = useAgentStore();

  if (agent) return <AgentDetail key={agent.id} agent={agent} />;
  if (status === "loading" || status === "idle") return <PageMessage>Loading agent…</PageMessage>;
  if (status === "error") return <EmptyState icon={CloudOff} heading="h1" title="The agent could not be loaded" action={<Button variant="outline" onClick={() => void refresh()}>Retry</Button>}>{error}</EmptyState>;
  return (
    <EmptyState icon={Trash2} heading="h1" title="Agent not found" action={<Link href="/agents" className={buttonVariants({ variant: "outline" })}>Back to agents</Link>}>
      It was removed, or you have no access to it.
    </EmptyState>
  );
}
