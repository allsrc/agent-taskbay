"use client";
import { useEffect, useState } from "react";
import { DefinitionList, Panel } from "./patterns/layout";
import { Button } from "./ui/button";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import type { ChannelStatus } from "@/shared/notification-types";

const REFRESH_MS = 10_000;

/** Administrator-only: the external channel's state. The address and secret live in server configuration and are never shown. */
export function NotificationChannelSettings() {
  const [status, setStatus] = useState<ChannelStatus>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    let active = true;
    const load = (first: boolean) => apiFetch<ChannelStatus>("/api/notifications/channel")
      .then((value) => { if (active) setStatus(value); }, (cause: unknown) => { if (active && first) setError(failureFromError(cause).message); });
    void load(true);
    const timer = setInterval(() => void load(false), REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, []);

  async function test() {
    setBusy(true); setError(""); setSent(false);
    try { await apiFetch("/api/notifications/test", { method: "POST" }); setSent(true); }
    catch (cause) { setError(failureFromError(cause, "Could not send the test.").message); }
    finally { setBusy(false); }
  }
  const failed = status?.counts.failed ?? 0;
  return (
    <Panel title="Webhook" description="Its address and secret are set in the server configuration and never shown here.">
      {error && <p role="alert" className="text-danger mb-3 text-sm">{error}</p>}
      {!status && !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {status && (
        <>
          <DefinitionList items={[
            { label: "State", value: <span data-testid="channel-state">{!status.configured ? "Not configured" : status.enabledForOrganization ? `On → ${status.host}` : "Configured for another organization"}</span> },
            ...(status.configured ? [
              { label: "Delivered (7 days)", value: status.counts.delivered },
              { label: "Waiting or retrying", value: status.counts.pending + status.counts.processing },
              { label: "Gave up (30 days)", value: <span className={failed ? "text-danger" : undefined}>{failed}</span> },
            ] : []),
          ]} />
          {!status.configured && <p className="mt-3 text-sm text-muted-foreground">To send a copy of each notification to a chat or another system, set <code className="font-mono text-xs">A2A_NOTIFY_WEBHOOK_URL</code> and its secret on the server. Until then a test reaches only your own notifications.</p>}
          {status.lastFailure && <p className="text-danger mt-3 text-sm">Last failure: {status.lastFailure.message ?? "Delivery failed."}</p>}
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-4">
            <Button variant="outline" disabled={busy} onClick={test}>Send test notification</Button>
            {sent && <span role="status" className="text-success text-sm">Queued. It will appear in your notifications.</span>}
          </div>
        </>
      )}
    </Panel>
  );
}
