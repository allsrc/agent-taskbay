"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ShieldCheck } from "lucide-react";
import { InfoCard } from "@/components/a2a/primitives";
import { DecisionStatusChip } from "@/components/approvals/badges";
import { RequestApprovalDialog } from "@/components/approvals/request-approval-dialog";
import { Button } from "@/components/ui/button";
import { expiryLabel, isExpired, isOpen } from "@/lib/approvals";
import { ago } from "@/lib/format-time";
import type { DecisionRequestView } from "@/shared/decision-types";

/**
 * Approvals recorded for one task, with the entry point to ask for a new one. `canRequest`: the task is active and this person may
 * send to its agent.
 */
export function TaskApprovals({ taskId, requests, error, canRequest, onChanged }: {
  taskId: string;
  /** Undefined while they load. */
  requests: DecisionRequestView[] | undefined;
  error?: string;
  canRequest: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  // A person's request cannot replace one the agent opened, so the server would refuse it.
  const agentAsks = requests?.find((request) => !request.requesterUserId && isOpen(request.status) && !isExpired(request.expiresAt));
  return (
    <InfoCard label="Approvals">
      {requests?.map((request) => (
        <Link key={request.id} href={`/approvals/${request.id}` as Route} className="hover:bg-accent/50 focus-visible:ring-ring/50 -mx-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-1 py-1.5 outline-none focus-visible:ring-3">
          <span dir="auto" className="min-w-0 flex-1 basis-40 truncate text-left text-[13px] font-medium">{request.title}</span>
          <span className="text-muted-foreground font-mono text-[11px]">{isOpen(request.status) ? expiryLabel(request.expiresAt) : ago(request.updatedAt)}</span>
          <DecisionStatusChip status={request.status} />
        </Link>
      ))}
      {requests?.length === 0 && <p className="text-muted-foreground pb-1 text-[13px]">No approvals for this task.</p>}
      {error && <p role="alert" className="text-danger text-[12px]">{error}</p>}
      {canRequest && requests && (agentAsks ? (
        <p className="text-muted-foreground mt-2 text-[12px]">
          {agentAsks.status === "changes_requested" ? "The agent's request was sent back. To propose something else, submit a new version of it." : "You can request another approval once the agent's own request is decided."}
        </p>
      ) : (
        <>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => setOpen(true)}><ShieldCheck /> Request approval</Button>
          {open && <RequestApprovalDialog taskId={taskId} open onOpenChange={setOpen} onCreated={onChanged} />}
        </>
      ))}
    </InfoCard>
  );
}
