"use client";

import { use, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, ShieldCheck } from "lucide-react";
import { Chip, EmptyState, InfoCard } from "@/components/a2a/primitives";
import { Page, PageMessage, ScreenFailed } from "@/components/console/page";
import { Callout } from "@/components/patterns/data-display";
import { TheirText } from "@/components/patterns/their-text";
import { DecisionStatusChip, RiskChip } from "@/components/approvals/badges";
import { AgentQuestion } from "@/components/approvals/agent-question";
import { DecisionButton } from "@/components/approvals/decision-button";
import { ActionInOrder, actionLabel, actionTexts, isActionValid, ProposedActionEditor, ProposedActionView } from "@/components/approvals/proposed-action";
import { ReadingOrder } from "@/components/approvals/reading-order";
import { Told } from "@/components/approvals/told";
import { useDecision } from "@/components/approvals/use-decision";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { currentRevision, executionSummary, expiryLabel, isExpired, isOpen, outcomeLabel, reviewerLabel, selfReviewNote, shortDigest, whyNotYou } from "@/lib/approvals";
import { CHANNEL_NAME } from "@/lib/channel-view";
import { formatDateTime } from "@/lib/format-time";
import { NO_EDIT_TEXT } from "@/shared/bar-text";
import { isolate } from "@/shared/isolate";
import { stateLabel } from "@/shared/task-view";
import { useServerResource } from "@/lib/use-server-resource";
import { useAgentStore } from "@/store/agent-store";
import type { DecisionDetail, DecisionOutcome, ProposedAction, ReviewerOption } from "@/shared/decision-types";
import { Identifier } from "@/components/patterns/identifier";
import { cn } from "@/lib/utils";

type Mode = "none" | "edit" | "delegate";
/** Saying no authorizes nothing, so it should never be hard. */
const NEEDS_NO_REASON: ReadonlySet<DecisionOutcome> = new Set(["approve", "reject"]);

export default function ApprovalReviewPage({ params }: { params: Promise<{ decisionId: string }> }) {
  const { decisionId } = use(params);
  const resource = useServerResource<DecisionDetail>(`/api/decisions/${encodeURIComponent(decisionId)}`);
  const detail = resource.data;

  if (resource.loading) return <PageMessage>Loading approval…</PageMessage>;
  if (!detail && resource.status !== 404) return <ScreenFailed title="The approval could not be loaded" error={resource.error} onRetry={resource.refresh} />;
  if (!detail) {
    return (
      <EmptyState icon={ShieldCheck} heading="h1" title="Approval not found" action={<Link href="/inbox" className={buttonVariants({ variant: "outline" })}>Back to Home</Link>}>
        It may have been removed, or it belongs to an agent you can&apos;t see.
      </EmptyState>
    );
  }
  return <ApprovalReview key={detail.request.id} detail={detail} refresh={resource.refresh} error={resource.error} />;
}

/** One approval: what is proposed, what the signed-in person may do about it, and the record. */
function ApprovalReview({ detail, refresh, error }: { detail: DecisionDetail; refresh: () => void; error?: string }) {
  const { request, revisions, decisions, executions, people, viewer, origin, question } = detail;
  const current = currentRevision(detail)!;
  const { decide, revise, busy, problem, dialog } = useDecision(request.id, refresh);
  const [rationale, setRationale] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const [chosen, setMode] = useState<Mode>("none");
  // What the person typed, and the version they typed it for. The server cannot tell that a text was meant for an older one, so it is not
  // used for a version that arrives meanwhile. The same goes for the question that it answers, which the server can tell.
  const [draft, setDraft] = useState<{ revision: number; action: ProposedAction; question?: string } | null>(null);
  const [delegate, setDelegate] = useState("");

  const expired = request.status === "expired" || (isOpen(request.status) && isExpired(request.expiresAt));
  const live = isOpen(request.status) && !expired;
  // Only someone who may operate the agent may see who else can. An agent that is not in the list says nothing, so the server is asked.
  const mayAsk = useAgentStore(({ status, agents }) => (status === "ready" || status === "error") && agents.find((candidate) => candidate.id === request.agentId)?.canOperate !== false);
  const reviewers = useServerResource<{ reviewers: ReviewerOption[] }>(live && mayAsk ? `/api/reviewers?taskId=${encodeURIComponent(request.taskId)}` : null).data?.reviewers ?? [];
  const mayDecide = live && viewer.mayDecide;
  const mayReject = live && viewer.mayReject;
  // Other values in a form that the agent does not ask for any more would answer something else. Somebody can lose the right to edit while the editor is open.
  const mayEdit = viewer.mayEdit && !question?.otherForm;
  const mode = chosen === "edit" && !mayEdit ? "none" : chosen;
  const assignee = request.assignedMembershipId && request.assignedMembershipId !== viewer.membershipId ? people[request.assignedMembershipId] ?? "another reviewer" : undefined;
  const why = live ? whyNotYou({ ...request, viewer }, assignee) : null;
  // The list holds the people who may operate the agent, which is what a new version takes.
  const mayRevise = live && request.status === "changes_requested" && !viewer.nobodyLeft && !question?.otherForm && reviewers.some((reviewer) => reviewer.self);
  const allowed = (outcome: DecisionOutcome) => request.policy.allowedOutcomes.includes(outcome);
  const edited = draft?.revision === current.number ? draft.action : current.action;
  const outdated = live && draft && draft.revision !== current.number ? draft : null;
  const change = (action: ProposedAction) => setDraft({ revision: current.number, action, question: draft?.revision === current.number ? draft.question : question?.mark });
  const asksAnew = mode === "edit" && question?.waiting && draft?.revision === current.number && draft.question !== question.mark;
  const changed = JSON.stringify(edited) !== JSON.stringify(current.action);
  const rejectLabel = request.requesterUserId === viewer.userId ? "Withdraw" : "Reject";
  const agent = request.agentName ?? "the agent";
  // What the reviewer who sent it back wants changed.
  const wanted = request.status === "changes_requested" ? decisions.filter((decision) => decision.outcome === "request_changes").sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : undefined;

  async function submit(outcome: DecisionOutcome) {
    if (!NEEDS_NO_REASON.has(outcome) && !rationale.trim()) {
      setReasonMissing(true);
      reasonField.current?.focus();
      return;
    }
    const done = await decide(outcome, { detail, rationale, ...(outcome === "edit" ? { edit: edited, question: draft?.question } : {}), ...(outcome === "delegate" ? { delegateMembershipId: delegate } : {}) });
    if (!done) return;
    setRationale(""); setDraft(null); setDelegate(""); setMode("none");
    // The buttons go away with the decision; its outcome is up here.
    status.current?.focus();
  }
  const switchTo = (next: Mode) => { setMode(next); setReasonMissing(false); };
  const others = reviewers.filter((candidate) => !candidate.self);
  const working = (step: typeof busy) => busy === step && <Loader2 className="animate-spin" />;

  const person = (id: string | null | undefined) => (id && people[id]) || "Unknown user";
  const execution = executions[0];
  const reason = (hint: string) => (
    <>
      <Label htmlFor="rationale" className="mb-1.5">Rationale <span className="text-muted-foreground font-normal">({hint})</span></Label>
      <Textarea ref={reasonField} id="rationale" dir="auto" value={rationale} rows={2} maxLength={4000} disabled={busy !== null} aria-invalid={reasonMissing || undefined} aria-describedby={reasonMissing ? "rationale-missing" : undefined}
        onChange={(event) => { setRationale(event.target.value); setReasonMissing(false); }} />
      {reasonMissing && <p id="rationale-missing" role="alert" className="text-danger mt-1 text-[13px]">Say why first. It is kept in the record.</p>}
    </>
  );

  return (
    <Page
      detail
      size="wide"
      title={request.title}
      eyebrow={<span ref={status} tabIndex={-1} className="focus-visible:ring-ring/50 flex w-fit flex-wrap items-center gap-2 rounded-full outline-none focus-visible:ring-3"><DecisionStatusChip status={request.status} /><RiskChip risk={request.risk} /></span>}
      description={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <span className="own-box"><bdi>{request.agentName ?? "Agent"}</bdi></span>
          <span>Requested by {request.requesterUserId ? <bdi>{person(request.requesterUserId)}</bdi> : "the agent"}, {formatDateTime(request.createdAt)}</span>
          {(live || expired) && <span className={cn(expired && "text-danger")}>{expiryLabel(request.expiresAt)}</span>}
          <Link href={`/tasks/${request.taskId}`} className="text-brand-text underline underline-offset-2">View task{request.taskState ? ` (${stateLabel(request.taskState).toLowerCase()})` : ""}</Link>
          <Identifier kind="approval" value={request.id} head={8} />
        </span>
      }
    >
      {dialog}
      {(error || problem) && <Callout tone="danger" className="mb-4">{problem ?? error}</Callout>}
      {request.summary && <TheirText className="mb-4 max-w-3xl text-sm">{request.summary}</TheirText>}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 2xl:grid-cols-3 2xl:items-start">
        <div className="space-y-4 2xl:col-span-2">
        <InfoCard label={`Proposed action · revision ${current.number}`}>
          <AgentQuestion question={question} taskId={request.taskId} pending={request.status === "pending"} mayEdit={mayDecide && mayEdit && allowed("edit")} className="mb-4" />
          <p className="text-muted-foreground mb-2 text-xs">{actionLabel(current.action)}</p>
          <ProposedActionView action={current.action} />
          <ActionInOrder action={current.action} request={request} question={question} />
          <div className="text-muted-foreground mt-4 space-y-1 border-t pt-3 text-xs">
            {mayDecide && !question?.other && <p>Approving sends exactly this content, once.</p>}
            <p data-testid="origin">
              {origin.startedByUserId ? `${origin.startedByUserId === viewer.userId ? "You" : isolate(person(origin.startedByUserId))} ${origin.likely ? "may have started" : "started"} this task.`
                : origin.outside ? "Started outside Taskbay; who started it is not known." : "Who started this task is not known."}
              {!request.requesterUserId && " The agent asked for this approval and cannot decide it."}
            </p>
            <Identifier kind="digest" label="Digest" value={current.digest} head={12} />
          </div>
        </InfoCard>

        {outdated && (
          <Callout tone="warning" title={`Revision ${current.number} arrived while you were typing`}>
            <p className="mb-2">You wrote this for revision {outdated.revision}. It is not used. Copy what you still need, and start from the new version.</p>
            <div className="max-h-48 overflow-y-auto" data-testid="outdated-draft"><ProposedActionView action={outdated.action} /></div>
            <Button className="mt-2.5" size="sm" variant="outline" onClick={() => setDraft(null)}>Discard my text</Button>
          </Callout>
        )}

        {mayDecide && (
          <InfoCard label="Your decision">
            {assignee && <p className="text-muted-foreground mb-3 text-sm" data-testid="assigned-to">This approval is assigned to <bdi>{assignee}</bdi>. As an administrator you can decide it too.</p>}
            {reason(mode === "none" ? `optional for Approve and ${rejectLabel}` : "required")}
            {mode === "edit" && (
              <div className="mt-3">
                <Label htmlFor="edited-action" className="mb-1.5">Edited action</Label>
                <ProposedActionEditor id="edited-action" action={edited} onChange={change} disabled={busy !== null} />
                {changed && <ReadingOrder texts={actionTexts(edited)} beside={[request.title, request.summary]} />}
                {asksAnew && (
                  <Callout tone="warning" title="The agent changed its question while you were typing" className="mt-3">
                    <p className="mb-2">Read what it asks now, above. Your text is kept.</p>
                    <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft!, question: question!.mark })}>Answer the new question</Button>
                  </Callout>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <DecisionButton variant="default" disabled={busy !== null || asksAnew || !changed || !isActionValid(edited)} onClick={() => void submit("edit")}>{working("edit")} Approve edited version</DecisionButton>
                  <Button variant="outline" onClick={() => { switchTo("none"); setDraft(null); }}>Cancel edit</Button>
                </div>
                {!changed && <p className="text-muted-foreground mt-1 text-[12px]">Change the content to enable this.</p>}
              </div>
            )}
            {mode === "delegate" && (
              <div className="mt-3">
                <Label htmlFor="delegate" className="mb-1.5">Hand over to</Label>
                <NativeSelect id="delegate" value={delegate} onChange={(event) => setDelegate(event.target.value)} disabled={busy !== null}>
                  <option value="">Choose a reviewer…</option>
                  {others.map((candidate) =>
                    <option key={candidate.membershipId} value={candidate.membershipId} disabled={candidate.barred !== null}>{reviewerLabel(candidate)}</option>)}
                </NativeSelect>
                {others.every((candidate) => candidate.barred) && <p className="text-muted-foreground mt-1 text-[12px]">Nobody else can review this. An administrator can give someone access to the agent.</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  <DecisionButton variant="default" disabled={busy !== null || !delegate} onClick={() => void submit("delegate")}>{working("delegate")} Delegate</DecisionButton>
                  <Button variant="outline" onClick={() => switchTo("none")}>Cancel</Button>
                </div>
              </div>
            )}
            {allowed("edit") && !viewer.mayEdit && <p className="text-muted-foreground mt-2 text-[13px]" data-testid="no-edit">{NO_EDIT_TEXT}</p>}
            {mode === "none" && (
              <div className="mt-3 flex flex-wrap gap-2">
                {allowed("approve") && <DecisionButton variant="default" disabled={busy !== null} onClick={() => void submit("approve")}>{working("approve")} Approve…</DecisionButton>}
                {allowed("edit") && mayEdit && <DecisionButton variant="outline" disabled={busy !== null} onClick={() => switchTo("edit")}>Edit…</DecisionButton>}
                {allowed("request_changes") && <DecisionButton variant="outline" disabled={busy !== null} onClick={() => void submit("request_changes")}>{working("request_changes")} Request changes</DecisionButton>}
                {allowed("delegate") && <DecisionButton variant="outline" disabled={busy !== null} onClick={() => switchTo("delegate")}>Delegate…</DecisionButton>}
                {mayReject && <DecisionButton variant="destructive" disabled={busy !== null} onClick={() => void submit("reject")}>{working("reject")} {rejectLabel}</DecisionButton>}
              </div>
            )}
          </InfoCard>
        )}

        {why && (
          <InfoCard label={viewer.assignedTo ? "Assigned to someone who can no longer decide it" : viewer.nobodyLeft ? "Nobody is left who may approve" : request.status === "changes_requested" ? "Waiting for a new version" : "Waiting for someone else"}>
            <p className="text-sm" data-testid="blocked-reason">{why}</p>
            {wanted?.rationale && (
              <blockquote className="mt-3 border-l-2 pl-3 text-sm" data-testid="wanted-changes">
                <TheirText>{wanted.rationale}</TheirText>
                <footer className="text-muted-foreground mt-0.5 text-xs"><bdi>{person(wanted.reviewerUserId)}</bdi></footer>
              </blockquote>
            )}
            {mayReject && (
              <div className="mt-4 border-t pt-4">
                {reason("optional")}
                <DecisionButton className="mt-3" variant="destructive" disabled={busy !== null} onClick={() => void submit("reject")}>{working("reject")} {rejectLabel}</DecisionButton>
                <p className="text-muted-foreground mt-2 text-[12px]">This closes the request. Nothing is sent to <bdi>{agent}</bdi>.</p>
              </div>
            )}
          </InfoCard>
        )}

        {mayRevise && (
          <InfoCard label="Revise the proposal">
            <p className="text-muted-foreground mb-2 text-[13px]">Submit a new version to put it back in the queue. Whoever writes it cannot decide it, unless this installation allows that.</p>
            <ProposedActionEditor id="revision" action={edited} onChange={change} disabled={busy !== null} />
            <DecisionButton className="mt-2" variant="default" disabled={busy !== null || !changed || !isActionValid(edited)} onClick={async () => { if (await revise(detail, edited)) setDraft(null); }}>
              {working("revise")} Submit revised proposal</DecisionButton>
          </InfoCard>
        )}

        {expired && (
          <InfoCard label="Expired">
            <p className="text-sm">This request passed its deadline and can no longer authorize an action. Open a new request from the task if it is still needed.</p>
          </InfoCard>
        )}
        {request.status === "superseded" && (
          <InfoCard label="Superseded">
            <p className="text-sm">A newer request replaced this one, or the task has finished. It can no longer authorize an action.</p>
          </InfoCard>
        )}

        {execution && (
          <InfoCard label="Result">
            <p className="text-sm font-medium" data-testid="execution-summary">{executionSummary(execution)}</p>
            {execution.error && <p className="text-danger mt-1 text-[12px]">{execution.error}</p>}
            <dl className="mt-2 flex flex-col gap-1.5 font-mono text-[11px]">
              {([["Approved revision digest", <Identifier key="d" kind="digest" label="Digest" value={execution.revisionDigest} head={12} />],
                ["Message sent", <Identifier key="m" kind="message" label="Message ID" value={execution.messageId} head={8} />],
                ["Command", <Identifier key="c" kind="command" label="Command ID" value={execution.commandId} head={8} />],
                ["Last checked", formatDateTime(execution.updatedAt)]] as Array<[string, React.ReactNode]>).map(([key, value]) => (
                <div key={key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5"><dt className="text-muted-foreground">{key}</dt><dd className="min-w-0 max-w-full text-right">{value}</dd></div>))}
            </dl>
          </InfoCard>
        )}

        </div>

        <div className="space-y-4">
        {/* Until there is a decision, the card above says who can make one. */}
        {(decisions.length > 0 || !live) && <InfoCard label="Decision record">
          {decisions.length === 0 && <p className="text-muted-foreground text-[13px]">Closed without a decision.</p>}
          {decisions.map((decision) => {
            const revision = revisions.find((candidate) => candidate.id === decision.revisionId);
            return (
              <div key={decision.id} className="border-border border-t py-2 first:border-t-0 first:pt-0 last:pb-0">
                <div className="flex items-baseline gap-2"><span className="text-sm font-medium">{outcomeLabel(decision, request)}</span>
                  <span className="text-muted-foreground ml-auto font-mono text-[11px]">{formatDateTime(decision.createdAt)}</span></div>
                <p className="text-[12px]">by <bdi>{person(decision.reviewerUserId)}</bdi>{decision.via && ` in ${CHANNEL_NAME[decision.via.surface]}`}{decision.delegateMembershipId && <> → <bdi>{person(decision.delegateMembershipId)}</bdi></>} · revision {revision?.number ?? "?"} ({shortDigest(decision.revisionDigest)})</p>
                {selfReviewNote(decision) && <p className={cn("mt-0.5 text-[12px]", decision.outcome === "reject" ? "text-muted-foreground" : "text-warning")} data-testid="self-review">{selfReviewNote(decision)}</p>}
                {decision.rationale ? <TheirText className="mt-0.5 text-[13px]">{decision.rationale}</TheirText>
                  : decision.outcome === "reject" && <p className="text-muted-foreground mt-0.5 text-[13px]">No reason given.</p>}
              </div>
            );
          })}
        </InfoCard>}

        {(mayAsk || viewer.mayReject) && <Told requestId={request.id} revision={request.currentRevision} />}

        <InfoCard label="Audit">
          <p className="text-muted-foreground mb-2 text-[13px]">Every step of this request, and the task it belongs to, is kept in a permanent audit trail.</p>
          <Link href={`/audit?taskId=${request.taskId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>View the audit trail for this task</Link>
        </InfoCard>

        {/* The first and only version is the proposed action above. */}
        {revisions.length > 1 && <InfoCard label="Revisions">
          {[...revisions].reverse().map((revision) => (
            <div key={revision.id} className="border-border border-t py-2 first:border-t-0 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2"><Chip>#{revision.number}</Chip>
                {revision.id === current.id && <span className="text-brand-text font-mono text-[11px]">current</span>}
                <span className="text-muted-foreground ml-auto font-mono text-[11px]">{revision.authorType === "agent" ? "the agent" : <bdi>{person(revision.authorUserId)}</bdi>} · {formatDateTime(revision.createdAt)}</span></div>
              <div className="mt-1.5 max-h-40 overflow-y-auto"><ProposedActionView action={revision.action} /></div>
            </div>
          ))}
        </InfoCard>}
        </div>
      </div>
    </Page>
  );
}
