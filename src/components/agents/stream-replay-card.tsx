"use client";

import { useState } from "react";
import { Switch } from "@/components/ui/switch";

/** Whether this agent sends earlier artifact chunks again when its stream is reopened. Only an administrator can change it, and that is audited. */
export function StreamReplayCard({ agentId, enabled, admin, onChanged }: {
  agentId: string;
  enabled: boolean;
  admin: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: boolean) {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/agents/${agentId}/settings`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ streamReplaysChunks: next }) });
      if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? "Could not change the setting.");
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not change the setting.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="bg-card rounded-lg border p-4 text-sm" aria-label="Stream replay">
      <label className="flex items-center justify-between gap-3">
        <span className="font-medium">Agent replays chunks on reconnect</span>
        <Switch checked={enabled} disabled={!admin || saving} onCheckedChange={(next) => void change(next)} aria-label="Agent replays chunks on reconnect" />
      </label>
      <p className="text-muted-foreground mt-1.5">Leave off unless text appears twice after a stream reconnects. When on, a new chunk identical to an earlier one can be dropped.</p>
      {error && <p role="alert" className="text-danger mt-1.5">{error}</p>}
    </section>
  );
}
