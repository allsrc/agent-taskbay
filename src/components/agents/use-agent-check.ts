import { useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import { useAgentStore } from "@/store/agent-store";

/** Asks an agent for its card now instead of waiting for the next background check. The answer can take 10 seconds. */
export function useAgentCheck(agentId: string) {
  const refresh = useAgentStore((state) => state.refresh);
  const [checking, setChecking] = useState(false);
  /** Why the last check started here failed. */
  const [failure, setFailure] = useState<string | null>(null);

  async function check(): Promise<boolean> {
    setChecking(true);
    setFailure(null);
    try {
      await apiFetch(`/api/agents/${encodeURIComponent(agentId)}`);
      return true;
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : "The agent could not be reached.");
      return false;
    } finally {
      await refresh();
      setChecking(false);
    }
  }

  return { checking, failure, check };
}
