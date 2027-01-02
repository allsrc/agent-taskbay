"use client";

import { useCallback, useEffect, useState } from "react";
import { DefinitionList } from "@/components/patterns/layout";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import type { ChannelStatus } from "@/shared/notification-types";

const REFRESH_MS = 10_000;

/** How the messages to the webhook fare, and a way to send one. */
export function WebhookNumbers() {
  const [status, setStatus] = useState<ChannelStatus>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const load = useCallback(() => apiFetch<ChannelStatus>("/api/notifications/channel"), []);
  useEffect(() => {
    let active = true;
    const read = () => void load().then((value) => { if (active) setStatus(value); }, () => undefined);
    read();
    const timer = setInterval(() => { if (!document.hidden) read(); }, REFRESH_MS);
    return () => { active = false; clearInterval(timer); };
  }, [load]);
  const test = async () => {
    setBusy(true); setError(""); setSent(false);
    try { await apiFetch("/api/notifications/test", { method: "POST" }); setSent(true); setStatus(await load()); }
    catch (cause) { setError(failureFromError(cause, "Could not send the test.").message); }
    finally { setBusy(false); }
  };
  if (!status) return null;
  const { pending, processing, delivered, failed } = status.counts;
  return (
    <div className="mt-4 space-y-4 border-t pt-4">
      <DefinitionList items={[{ label: "Sent (7 days)", value: delivered }, { label: "Waiting", value: pending + processing }, { label: "Not sent (30 days)", value: <span className={failed ? "text-danger" : undefined}>{failed}</span> }]} />
      {status.lastFailure && <p className="text-sm text-muted-foreground">Last one that was not sent: {status.lastFailure.message ?? "no reason was stored."}</p>}
      {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      {status.enabledForOrganization && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={busy} onClick={() => void test()}>Send test</Button>
          {sent && <span role="status" className="text-sm text-muted-foreground">On its way. It also appears in your notifications.</span>}
        </div>
      )}
    </div>
  );
}
