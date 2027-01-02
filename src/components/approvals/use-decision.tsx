"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { AgentQuestion } from "@/components/approvals/agent-question";
import { ActionInOrder, ProposedActionView } from "@/components/approvals/proposed-action";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { apiFetch } from "@/lib/api-fetch";
import { IdempotencyKeys, currentRevision, outcomeLabel } from "@/lib/approvals";
import { CommandFailureError } from "@/lib/command-failure";
import type { DecisionDetail, DecisionOutcome, ProposedAction } from "@/shared/decision-types";

export interface DecisionInput {
  /** The request as the person sees it. Left out, it is read first, so what the confirmation shows is what is approved. */
  detail?: DecisionDetail;
  rationale?: string;
  edit?: ProposedAction;
  /** With an edit: the mark of the question that the person read for it. */
  question?: string;
  delegateMembershipId?: string;
}

/**
 * Deciding one approval, the same from the chat and from its own page: the confirmation that shows the exact content, one
 * idempotency key per decision, and what went wrong. `onChanged` runs after a decision and after a refusal, because a refusal
 * usually means that the request is no longer what the screen shows. Render `dialog` once.
 */
export function useDecision(requestId: string, onChanged: () => void) {
  const { confirm, dialog } = useConfirm();
  const keys = useRef(new IdempotencyKeys());
  const [busy, setBusy] = useState<DecisionOutcome | "revise" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const address = `/api/decisions/${encodeURIComponent(requestId)}`;

  /** Resolves to true when it is done, and to false when the person changed their mind or the server refused. */
  async function run(step: NonNullable<typeof busy>, work: () => Promise<string | undefined>): Promise<boolean> {
    setBusy(step);
    setProblem(null);
    try {
      const done = await work();
      if (done === undefined) return false;
      toast.success(done);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : "The request failed.");
      onChanged();
      return false;
    } finally {
      setBusy(null);
    }
    onChanged();
    return true;
  }

  const decide = (outcome: DecisionOutcome, { detail, rationale = "", edit, question, delegateMembershipId }: DecisionInput = {}) => run(outcome, async () => {
    const shown = detail ?? await apiFetch<DecisionDetail>(address);
    if (outcome === "approve") {
      const revision = currentRevision(shown);
      if (!revision) throw new Error("The approval has no proposed action.");
      // The agent asks something else now, so the text would be held back.
      const outdated = shown.question?.other === true;
      const confirmed = await confirm({
        title: <>Approve “<bdi>{shown.request.title}</bdi>”?</>,
        description: outdated ? undefined : "This exact content is sent to the agent once. It cannot be undone.",
        body: (
          <>
            {(outdated || shown.question?.otherForm) && <AgentQuestion question={shown.question} taskId={shown.request.taskId} />}
            <div className="max-h-[min(16rem,25dvh)] overflow-y-auto only:max-h-[min(16rem,50dvh)] rounded-lg border bg-sunken p-3"><ProposedActionView action={revision.action} /></div>
            {/* On its own, and both low enough for a low window, so that a long action does not push it out of sight. */}
            <ActionInOrder action={revision.action} request={shown.request} question={shown.question} className="max-h-[min(16rem,25dvh)] overflow-y-auto" />
          </>
        ),
        confirmLabel: outdated ? "Approve anyway" : "Approve and send", irreversible: true,
      });
      if (!confirmed) return undefined;
    }
    const body = { outcome, rationale: rationale.trim(), expectedRevision: shown.request.currentRevision, ...(edit ? { edit } : {}), ...(question ? { question } : {}), ...(delegateMembershipId ? { delegateMembershipId } : {}) };
    try {
      await apiFetch(`${address}/decisions`, { json: body, idempotencyKey: keys.current.keyFor(JSON.stringify(body)) });
    } catch (cause) {
      // Without a clear answer the decision may have been made. The key stays, so trying again repeats that one instead of making another.
      if (cause instanceof CommandFailureError && cause.status !== undefined && cause.status < 500) keys.current.clear();
      throw cause;
    }
    keys.current.clear();
    return outcomeLabel({ outcome, reviewerUserId: shown.viewer.userId }, shown.request);
  });

  const revise = (detail: DecisionDetail, action: ProposedAction) => run("revise", async () => {
    await apiFetch(`${address}/revisions`, { json: { action, expectedRevision: detail.request.currentRevision } });
    return "Revised proposal submitted";
  });

  return { decide, revise, busy, problem, dialog };
}
