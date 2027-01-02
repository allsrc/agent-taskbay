import { Loader2, RefreshCw } from "lucide-react";
import { Callout } from "@/components/patterns/data-display";
import { Pill, StatusDot } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { ago } from "@/lib/format-time";
import { agentStatus, type AgentStatus } from "@/shared/agent-status";
import { SKILL_ROUTING_EXTENSION } from "@/shared/extensions/uris";
import type { Tone } from "@/shared/tone";
import type { CatalogAgent } from "@/store/agent-store";

/** The words and the color for each status, the same on every screen. */
export const AGENT_STATUS: Record<AgentStatus, { label: string; tone: Tone }> = {
  ready: { label: "Reachable", tone: "success" },
  no_supported_interface: { label: "Not supported", tone: "warning" },
  unreachable: { label: "Unreachable", tone: "danger" },
  checking: { label: "Checking", tone: "neutral" },
};

export const bindingName = (binding: string) => binding.toUpperCase() === "GRPC" ? "gRPC" : binding;

/** Why Taskbay cannot use an agent whose card offers these bindings. */
export function unsupportedText(bindings: readonly string[]): string {
  if (!bindings.length) return "This agent's card lists no address to talk to.";
  const names = bindings.map(bindingName);
  // The binding is right but the entry is not usable, for example because its address is missing.
  if (names.some((name) => ["JSONRPC", "HTTP+JSON"].includes(name.toUpperCase()))) return "This agent's card lists no address that Taskbay can use.";
  return `This agent only offers ${names.join(" and ")}, which Taskbay cannot use.`;
}

/** What keeps the agent from being used, in one sentence. Undefined when nothing does. */
export function agentProblem(agent: CatalogAgent): string | undefined {
  switch (agentStatus(agent)) {
    case "ready": return undefined;
    case "checking": return "Taskbay is asking this agent for its card.";
    case "unreachable": return agent.reachedAt ? `Last reached ${ago(agent.reachedAt)}.` : "It has never answered.";
    case "no_supported_interface": return unsupportedText(agent.view?.bindings ?? []);
  }
}

/** Why someone cannot send to this agent. Access to one skill is enough only where the agent promises to stay within a skill. */
export const accessNeeded = (agent: CatalogAgent) => `Sending to this agent needs operate access to ${
  agent.view?.extensions.includes(SKILL_ROUTING_EXTENSION) ? "it or to one of its skills" : "the whole agent"}. An administrator can grant it.`;

/** For a list row, where a word would repeat on every line. Its meaning is read out and shown on hover. */
export function AgentStatusDot({ agent }: { agent: CatalogAgent }) {
  const { label, tone } = AGENT_STATUS[agentStatus(agent)];
  return <span title={label} className="relative inline-flex"><StatusDot tone={tone} /><span className="sr-only">{label}</span></span>;
}

export function AgentStatusPill({ agent }: { agent: CatalogAgent }) {
  const status = agentStatus(agent);
  const { label, tone } = AGENT_STATUS[status];
  return <Pill tone={tone} dot live={status === "checking"}>{label}{agent.view ? ` · Agent Card v${agent.view.version}` : ""}</Pill>;
}

/** Says why an agent cannot be used and offers to ask it again. Renders nothing for an agent that is ready. */
export function AgentProblem({ agent, checking, failure, onCheck, showsCard = false, className }: {
  agent: CatalogAgent; checking: boolean; failure?: string | null; onCheck: () => void; className?: string;
  /** The page shows the agent's card below. */
  showsCard?: boolean;
}) {
  const status = agentStatus(agent);
  if (status === "ready") return null;
  const title = { unreachable: "This agent could not be reached", no_supported_interface: "Taskbay cannot talk to this agent", checking: "Waiting for this agent" }[status];
  return (
    <Callout
      tone={status === "checking" ? "info" : AGENT_STATUS[status].tone}
      title={title}
      className={className}
      action={<Button size="sm" variant="outline" disabled={checking} onClick={onCheck}>{checking ? <Loader2 className="animate-spin" /> : <RefreshCw />} Check now</Button>}
    >
      <p>{agentProblem(agent)}{status === "unreachable" && showsCard && agent.view ? " What you see below is from its last card." : ""}</p>
      {failure && <p className="mt-1 font-mono text-xs break-words">{failure}</p>}
    </Callout>
  );
}
