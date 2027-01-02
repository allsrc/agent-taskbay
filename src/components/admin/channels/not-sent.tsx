"use client";

import { useEffect, useState } from "react";
import { Panel } from "@/components/patterns/layout";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import { problemText } from "@/lib/channel-problems";
import { formatDateTime } from "@/lib/format-time";
import type { ChannelKind, NotSentView } from "@/shared/channel-types";

/** A list to read: nothing here is tried again. `total` is how many there are now; the list is read again when it changes. */
export function NotSent({ kind, total }: { kind: ChannelKind; total: number }) {
  const [items, setItems] = useState<NotSentView[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void apiFetch<{ items: NotSentView[] }>(`/api/channels/${kind}/not-sent`).then(({ items: next }) => { if (active) { setItems(next); setError(""); } }, (cause: unknown) => { if (active) setError(failureFromError(cause).message); });
    return () => { active = false; };
  }, [kind, total]);
  return (
    <Panel title="Not sent" description="Not tried again. In Taskbay people see all of it." bodyClassName="p-0 sm:p-0">
      {error && <p role="alert" className="text-danger p-4 text-sm sm:px-5">{error}</p>}
      {!items && !error && <p role="status" className="p-4 text-sm text-muted-foreground sm:px-5">Loading…</p>}
      {items && (
        <ul className="divide-y" aria-label="Not sent">
          {items.map(({ id, person, what, errorCode, at }) => (
            <li key={id} className="space-y-0.5 px-4 py-3 text-sm sm:px-5">
              <p className="break-words"><bdi className="font-medium">{person}</bdi> · <bdi>{what}</bdi></p>
              <p className="text-muted-foreground">{errorCode ? problemText(errorCode, { kind }) : "No reason was stored."}</p>
              <p className="text-xs text-subtle-foreground">{formatDateTime(at)}</p>
            </li>
          ))}
        </ul>
      )}
      {items && items.length < total && <p className="border-t px-4 py-3 text-xs text-muted-foreground sm:px-5">The latest {items.length} of {total}.</p>}
    </Panel>
  );
}
