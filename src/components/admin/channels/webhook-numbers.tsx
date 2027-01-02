"use client";

import { useEffect, useState } from "react";
import { DefinitionList } from "@/components/patterns/layout";
import { apiFetch } from "@/lib/api-fetch";
import type { ChannelStatus } from "@/shared/notification-types";

/** How the messages to the webhook fare. Read again together with the page: `readAt` is what was read last. */
export function WebhookNumbers({ readAt }: { readAt: unknown }) {
  const [status, setStatus] = useState<ChannelStatus>();
  useEffect(() => {
    let active = true;
    // The page around it says when the server does not answer.
    void apiFetch<ChannelStatus>("/api/notifications/channel").then((value) => { if (active) setStatus(value); }, () => undefined);
    return () => { active = false; };
  }, [readAt]);
  if (!status) return null;
  const { counts: { pending, processing, delivered, failed }, lastFailure } = status;
  return (
    <div className="mt-4 border-t pt-4">
      <DefinitionList items={[{ label: "Sent (7 days)", value: delivered }, { label: "Waiting", value: pending + processing }, { label: "Not sent (30 days)", value: <span className={failed ? "text-danger" : undefined}>{failed}</span> }]} />
      {lastFailure && <p className="mt-2.5 text-sm text-muted-foreground">The last one that was not sent: {lastFailure.message ?? "No reason was stored."}</p>}
    </div>
  );
}
