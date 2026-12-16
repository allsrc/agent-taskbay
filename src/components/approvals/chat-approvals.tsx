"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { RiskChip } from "@/components/approvals/badges";
import { ProposedActionView } from "@/components/approvals/proposed-action";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { IdempotencyKeys, expiryLabel, isExpired, isOpen } from "@/lib/approvals";
import { useServerResource } from "@/lib/use-server-resource";
import { cn } from "@/lib/utils";
import type { DecisionDetail, DecisionRequestView } from "@/shared/decision-types";

/**
 * Open approvals for one task, shown where the person is already looking: in the chat, under the task.
 * Approve sends the current revision after a confirmation that shows exactly what is sent; every other outcome
 * (edit, request changes, delegate, reject) needs a rationale and lives on the full review page.
 * The server decides who may approve; a refusal is shown inline with the way to the full page.
 */
export function ChatApprovals({ taskId, refreshKey }: { taskId: string; refreshKey?: string }) {
  const resource = useServerResource<{ decisions: DecisionRequestView[] }>(
    `/api/decisions?taskId=${encodeURIComponent(taskId)}${refreshKey ? `&_=${encodeURIComponent(refreshKey)}` : ""}`
  );
  const open = (resource.data?.decisions ?? []).filter((request) => isOpen(request.status) && !isExpired(request.expiresAt));
  if (open.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="chat-approvals">
      {open.map((request) => <ApprovalCard key={request.id} request={request} onDecided={resource.refresh} />)}
    </div>
  );
}

function ApprovalCard({ request, onDecided }: { request: DecisionRequestView; onDecided: () => void }) {
  const { confirm, dialog } = useConfirm();
  const keys = useRef(new IdempotencyKeys());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const href = `/inbox/approvals/${request.id}`;
  const high = request.risk === "high";

  async function approve() {
    setProblem(null);
    setBusy(true);
    try {
      const detailResponse = await fetch(`/api/decisions/${encodeURIComponent(request.id)}`, { cache: "no-store" });
      const detail = (await detailResponse.json()) as DecisionDetail & { error?: { message?: string } };
      if (!detailResponse.ok) throw new Error(detail?.error?.message ?? "The approval could not be loaded.");
      const current = detail.revisions.find((revision) => revision.number === detail.request.currentRevision) ?? detail.revisions.at(-1);
      if (!current) throw new Error("The approval has no proposed action.");
      const confirmed = await confirm({
        title: `Approve “${request.title}”?`,
        description: "This exact content is sent to the agent once. It cannot be undone.",
        body: <div className="max-h-64 overflow-y-auto rounded-lg border bg-sunken p-3"><ProposedActionView action={current.action} /></div>,
        confirmLabel: "Approve and send",
      });
      if (!confirmed) return;
      const body = { outcome: "approve", rationale: "", expectedRevision: detail.request.currentRevision };
      const response = await fetch(`/api/decisions/${encodeURIComponent(request.id)}/decisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": keys.current.keyFor(JSON.stringify(body)) },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => undefined);
      if (!response.ok) { keys.current.clear(); throw new Error(result?.error?.message ?? "The approval was refused."); }
      keys.current.clear();
      toast.success("Approved", { description: "Sent to the agent." });
      onDecided();
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "The approval failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={`Approval: ${request.title}`}
      className={cn(
        "bg-card flex flex-col gap-3 overflow-hidden rounded-xl border p-3.5",
        high ? "border-warning/60" : "border-border"
      )}
    >
      {dialog}
      <div className="flex items-start gap-2.5">
        <ShieldAlert className={cn("mt-0.5 size-4 shrink-0", high ? "text-warning" : "text-brand-text")} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-muted-foreground text-xs font-medium">Needs your approval</p>
          <h4 className="font-heading text-[15px] font-semibold leading-snug">{request.title}</h4>
          {request.summary && <p className="text-muted-foreground mt-0.5 text-sm">{request.summary}</p>}
        </div>
        <RiskChip risk={request.risk} />
      </div>
      {problem && <p role="alert" className="text-danger text-[13px]">{problem} <Link href={href} className="underline">Open the full review</Link></p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void approve()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />} Approve…
        </Button>
        <Link href={href} className={buttonVariants({ size: "sm", variant: "outline" })}>Review or reject</Link>
        <span className="text-muted-foreground ml-auto text-xs">{expiryLabel(request.expiresAt)}</span>
      </div>
    </section>
  );
}
