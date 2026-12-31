"use client";

import { InfoCard } from "@/components/a2a/primitives";
import { Switch } from "@/components/ui/switch";
import { useAgentSetting } from "./use-agent-setting";

/** Whether this agent sends earlier artifact chunks again when its stream is reopened. For administrators; every change is audited. */
export function StreamReplayCard({ agentId, enabled, onChanged }: { agentId: string; enabled: boolean; onChanged: () => void | Promise<void> }) {
  const { saving, error, save } = useAgentSetting(agentId, onChanged);
  return (
    <InfoCard label="Stream replay">
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="font-medium">Agent replays chunks on reconnect</span>
        <Switch checked={enabled} disabled={saving} onCheckedChange={(next) => void save({ streamReplaysChunks: next })} aria-label="Agent replays chunks on reconnect" />
      </label>
      <p className="mt-1.5 text-sm text-muted-foreground">Leave off unless text appears twice after a stream reconnects. When on, a new chunk identical to an earlier one can be dropped.</p>
      {error && <p role="alert" className="mt-1.5 text-sm text-danger">{error}</p>}
    </InfoCard>
  );
}
