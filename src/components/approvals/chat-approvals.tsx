"use client";

import Link from "next/link";
import type { Route } from "next";
import { Loader2, ShieldAlert } from "lucide-react";
import { RiskChip } from "@/components/approvals/badges";
import { useDecision } from "@/components/approvals/use-decision";
import { DecisionButton } from "@/components/approvals/decision-button";
import { TheirText } from "@/components/patterns/their-text";
import { buttonVariants } from "@/components/ui/button";
import { expiryLabel, isExpired, isOpen, whyNotYou } from "@/lib/approvals";
import { cn } from "@/lib/utils";
import type { DecisionRequestView } from "@/shared/decision-types";

/**
 * The open ones of these approvals, shown where the person is already looking: in the chat, under the task.
 * Approve sends the current revision after a confirmation that shows exactly what is sent; every other outcome
 * (edit, request changes, delegate, reject) needs a rationale and lives on the full review page.
 * Someone who may not decide reads why. The server says who may, and checks again.
 */
export function ChatApprovals({ requests, onDecided, onApproved }: {
  requests: DecisionRequestView[]; onDecided: () => void;
  /** The card with the pressed button goes away, so the focus needs another place. */
  onApproved?: () => void;
}) {
  const open = requests.filter((request) => isOpen(request.status) && !isExpired(request.expiresAt));
  if (open.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="chat-approvals">
      {open.map((request) => <ApprovalCard key={request.id} request={request} onDecided={onDecided} onApproved={onApproved} />)}
    </div>
  );
}

function ApprovalCard({ request, onDecided, onApproved }: { request: DecisionRequestView; onDecided: () => void; onApproved?: () => void }) {
  const { decide, busy, problem, dialog } = useDecision(request.id, onDecided);
  const href = `/approvals/${request.id}` as Route;
  const why = whyNotYou(request);
  const high = request.risk === "high";
  return (
    // A group, not a landmark, and named with its task: the approvals of two tasks can share a title.
    <div
      role="group"
      aria-label={`Approval: ${request.title}${request.taskTitle ? `, for “${request.taskTitle}”` : ""}`}
      className={cn(
        "bg-card flex flex-col gap-3 overflow-hidden rounded-xl border p-3.5",
        high ? "border-warning/60" : "border-border"
      )}
    >
      {dialog}
      <div className="flex items-start gap-2.5">
        <ShieldAlert className={cn("mt-0.5 size-4 shrink-0", high ? "text-warning" : "text-brand-text")} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground text-xs font-medium">{why ? "Waiting for an approval" : "Needs your approval"}</p>
          <h3 className="own-box font-heading text-[15px] font-semibold leading-snug break-words"><bdi>{request.title}</bdi></h3>
          {request.summary && <TheirText className="text-muted-foreground mt-0.5 text-sm">{request.summary}</TheirText>}
        </div>
        <RiskChip risk={request.risk} />
      </div>
      {why && <p className="text-sm" data-testid="why-not-you">{why}</p>}
      {problem && <p role="alert" className="text-danger text-[13px]">{problem} <Link href={href} className="underline">Open the full review</Link></p>}
      <div className="flex flex-wrap items-center gap-2">
        {!why && (
          <DecisionButton size="sm" onClick={() => void decide("approve").then((done) => { if (done) onApproved?.(); })} disabled={busy !== null}>
            {busy && <Loader2 className="animate-spin" />} Approve…
          </DecisionButton>
        )}
        <Link href={href} className={buttonVariants({ size: "sm", variant: "outline" })}>{why ? "Open approval" : "Review or reject"}</Link>
        <span className="text-muted-foreground ml-auto text-xs">{expiryLabel(request.expiresAt)}</span>
      </div>
    </div>
  );
}
