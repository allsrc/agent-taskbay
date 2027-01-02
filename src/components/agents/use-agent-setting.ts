import { useState } from "react";
import { apiFetch } from "@/lib/api-fetch";
import type { DiscoveryModeValue } from "@/lib/browse-tasks";
import type { ShareAction } from "@/shared/channel-types";

export interface AgentSettingsChange {
  nickname?: string | null;
  streamReplaysChunks?: boolean;
  extensionOverride?: boolean;
  taskDiscovery?: DiscoveryModeValue;
  taskDiscoveryHistoryDays?: number;
  approvalTeamId?: string | null;
  shareAction?: ShareAction;
}

/** Saves one setting of an agent and waits until the screen shows it. `save` resolves to whether it was saved. */
export function useAgentSetting(agentId: string, onChanged: () => void | Promise<void>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(change: AgentSettingsChange): Promise<boolean> {
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/settings`, { method: "PATCH", json: change });
      await onChanged();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the setting.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  return { saving, error, save };
}
