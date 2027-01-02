"use client";

import { InfoCard } from "@/components/a2a/primitives";
import { toldText } from "@/lib/approval-channels";
import { formatClock } from "@/lib/format-time";
import { useServerResource } from "@/lib/use-server-resource";
import type { ToldView } from "@/shared/channel-types";

/** Who was written to about an approval outside Taskbay. Nothing where no channel reaches people, and for somebody who may not see who they are. */
export function Told({ requestId, revision }: { requestId: string; revision: number }) {
  const { data: told, error, status } = useServerResource<ToldView | null>(`/api/decisions/${encodeURIComponent(requestId)}/told`);
  if (!told) return error && status !== 403 && status !== 404 ? <InfoCard label="Who was told"><p role="alert" className="text-danger text-[13px]">{error}</p></InfoCard> : null;
  // A mail names no version.
  const earlier = told.sent.filter(({ version }) => version !== null && version !== revision), now = told.sent.filter((row) => !earlier.includes(row));
  return (
    <InfoCard label="Who was told">
      <div className="space-y-1 text-[13px]" data-testid="told">
        {now.length > 0 ? <People rows={now} /> : <p className="text-muted-foreground">Told in Taskbay only.</p>}
        {told.everyoneElseAt && <p className="text-muted-foreground">Everyone else after {formatClock(told.everyoneElseAt)}</p>}
        {earlier.length > 0 && (
          <details>
            <summary className="text-brand-text focus-visible:ring-ring/50 w-fit cursor-pointer rounded text-xs outline-none focus-visible:ring-3">Earlier revisions</summary>
            <div className="mt-1"><People rows={earlier} versions /></div>
          </details>
        )}
      </div>
    </InfoCard>
  );
}

const People = ({ rows, versions = false }: { rows: ToldView["sent"]; versions?: boolean }) => (
  <ul className="space-y-1">
    {rows.map((row, index) => <li key={index} className="own-box break-words"><bdi>{row.name}</bdi>, {toldText(row)}{versions && ` · revision ${row.version}`}</li>)}
  </ul>
);
