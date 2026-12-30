"use client";

import { ContentViewer } from "@/components/content-viewer";
import { PartRenderer } from "@/components/PartRenderer";
import { Chip } from "@/components/a2a/primitives";
import type { NormalizedPart } from "@/shared/parts";

/** A message part inside a chat bubble: text through the shared content viewer, everything else via the full part renderer. */
export function BubblePart({ part, onUser = false }: { part: NormalizedPart; onUser?: boolean }) {
  if (!onUser && part.kind === "data" && part.mediaType === APPROVAL_REQUEST_MEDIA_TYPE) return <ApprovalRequestPart part={part} />;
  if (part.kind === "text" && typeof part.value === "string") {
    return <ContentViewer text={part.value} mediaType={part.mediaType} align={onUser ? "end" : "start"} infer={!onUser} />;
  }
  if (onUser && part.kind !== "data") {
    const kind = part.kind === "raw" ? "FILE" : part.kind === "url" ? "URL" : "DATA";
    const name = part.filename ?? (part.kind === "url" ? String(part.value) : "file");
    return (
      <div className="border-border bg-background rounded-lg border px-2 py-1.5 font-mono text-[11.5px] font-medium">
        {kind} · {name}
      </div>
    );
  }
  return (
    <div className="w-full">
      <PartRenderer part={part} />
    </div>
  );
}

const APPROVAL_REQUEST_MEDIA_TYPE = "application/vnd.agent-taskbay.approval-request+json";

/**
 * An approval request the agent sent. The decision itself is made on the approval card under the task, so the bubble
 * shows what was asked in words and keeps the exact payload one click away.
 */
function ApprovalRequestPart({ part }: { part: NormalizedPart }) {
  const value = (part.value && typeof part.value === "object" ? part.value : {}) as { title?: unknown; risk?: unknown };
  const title = typeof value.title === "string" ? value.title : "an action";
  const risk = typeof value.risk === "string" ? value.risk : null;
  return (
    <div className="w-full text-sm" data-testid="approval-request-part">
      <p>
        Asked for approval: <span className="font-medium">{title}</span>
        {risk && <span className="text-muted-foreground"> · {risk} risk</span>}
      </p>
      <details className="group mt-1.5">
        <summary className="text-muted-foreground hover:text-foreground cursor-pointer text-xs">Show the request as sent</summary>
        <div className="mt-2"><PartRenderer part={part} /></div>
      </details>
    </div>
  );
}

export { Chip };
