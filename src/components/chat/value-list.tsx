import type { ValueRow } from "@/lib/form-values";
import { cn } from "@/lib/utils";

/** The words of a form, and beside them what the agent gets where that is something else. */
function Words({ of: { words, sentAs }, below }: { of: ValueRow["value"]; below?: boolean }) {
  return <><bdi>{words}</bdi>{sentAs !== undefined && <> <span className={cn("text-muted-foreground text-xs font-normal", below && "block")}>sent as <bdi className="text-foreground font-mono">{sentAs}</bdi></span></>}</>;
}

/** The values of a form in words, each with what is really sent wherever the words do not say it. */
export function ValueList({ rows, className }: { rows: readonly ValueRow[]; className?: string }) {
  return (
    <dl className={cn("grid gap-x-3", className)}>
      {rows.map(({ key, label, value }) => (
        <div key={key} className="contents">
          <dt className="own-box text-muted-foreground min-w-0 break-words"><Words of={label} below /></dt>
          <dd className="own-box min-w-0 font-medium break-words whitespace-pre-wrap"><Words of={value} /></dd>
        </div>
      ))}
    </dl>
  );
}
