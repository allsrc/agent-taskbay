import { useMemo } from "react";
import { agentOptionLabel, useAgentStore } from "@/store/agent-store";

/** The connected agents by name, for lists of grants. A grant may still name an agent that was removed. */
export function useKnownAgents() {
  const agents = useAgentStore((state) => state.agents);
  const loaded = useAgentStore((state) => state.status === "ready" || state.agents.length > 0);
  return useMemo(() => {
    const known = new Map(agents.map((agent) => [agent.id, agent]));
    return {
      agents,
      /** Undefined until the list has loaded. */
      ids: loaded ? new Set(known.keys()) : undefined,
      name: (id: string) => { const agent = known.get(id); return agent ? agentOptionLabel(agent, agent.cardUrl) : loaded ? "Removed agent" : "Agent"; },
      /** What a grant covers: the skill's name on the card, or its ID when the card no longer lists it. */
      scope: (id: string, skillId: string | null) => skillId === null ? "whole agent" : known.get(id)?.view?.skills.find((skill) => skill.id === skillId)?.name ?? skillId,
    };
  }, [agents, loaded]);
}
