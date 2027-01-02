"use client";

import { use, useState } from "react";
import Link from "next/link";
import { CircleStop, Download, ListChecks, Loader2, MessageSquare, Radio, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Chip, EmptyState, InfoCard, StateChip } from "@/components/a2a/primitives";
import { CancelTasksDialog } from "@/components/tasks/cancel-tasks-dialog";
import { ContextSiblings } from "@/components/tasks/context-siblings";
import { RelatedTasks } from "@/components/tasks/related-tasks";
import { DiscoveredTaskNotice } from "@/components/tasks/discovered-task-notice";
import { attentionOf, TaskAttention } from "@/components/tasks/task-attention";
import { answeredForm, BubblePart } from "@/components/chat/part-content";
import { personOf } from "@/components/chat/timeline";
import { useConversationApprovals } from "@/components/chat/use-conversation-approvals";
import { useSession } from "@/components/session-context";
import { Page, PageMessage, ScreenFailed } from "@/components/console/page";
import { Callout } from "@/components/patterns/data-display";
import { Eyebrow, Pill, StatusDot } from "@/components/patterns/status";
import { TaskAudit } from "@/components/audit/task-audit";
import { RequestApprovalDialog } from "@/components/approvals/request-approval-dialog";
import { TaskApprovals } from "@/components/approvals/task-approvals";
import { useLastApproval } from "@/components/approvals/use-last-approval";
import { TaskNotes, TaskOwnership } from "@/components/workflow/task-ownership";
import { Button, buttonVariants } from "@/components/ui/button";
import { conversationKey } from "@/lib/conversations";
import { formatDateTime } from "@/lib/format-time";
import { runResubscribe } from "@/lib/run-message";
import { isActiveState, referencesOf, STATE_TONE, stateLabel, stateName, taskTitle } from "@/shared/task-view";
import { useServerResource } from "@/lib/use-server-resource";
import type { DecisionRequestView } from "@/shared/decision-types";
import type { DurableTaskView } from "@/shared/task-types";
import { useTaskStore } from "@/store/task-store";
import { Identifier, IdentifierList } from "@/components/patterns/identifier";
import { cn } from "@/lib/utils";

export default function TaskDetailPage({ params }: { params: Promise<{ taskId: string }> }) {
  const { taskId } = use(params);
  const resource = useServerResource<{ task: DurableTaskView }>(`/api/tasks/${encodeURIComponent(taskId)}`);
  const task = resource.data?.task;
  const stored = task && task.kind !== "message" ? task.localId : undefined;
  const conversation = useConversationApprovals(stored);
  const requests = useServerResource<{ decisions: DecisionRequestView[] }>(stored ? `/api/decisions?taskId=${encodeURIComponent(stored)}` : null);
  const last = useLastApproval(task?.state, requests);
  const viewer = useSession();
  const upsertTask = useTaskStore((state) => state.upsertTask);
  const [busy, setBusy] = useState<"subscribe" | null>(null);
  const [cancelSelection, setCancelSelection] = useState<"current" | "related" | null>(null);
  const [proposing, setProposing] = useState(false);

  if (resource.loading) return <PageMessage>Loading task…</PageMessage>;
  if (!task && resource.status !== 404) return <ScreenFailed title="The task could not be loaded" error={resource.error} onRetry={resource.refresh} />;
  if (!task) {
    return (
      <EmptyState
        icon={ListChecks}
        heading="h1"
        title="Task not found"
        action={<Link href="/tasks" className={buttonVariants({ variant: "outline" })}>Back to Work</Link>}
      >
        It may have been removed, or it belongs to an agent you can&apos;t see.
      </EmptyState>
    );
  }

  const active = task.kind !== "message" && isActiveState(task.state);
  const references = referencesOf(task);
  const attention = attentionOf(task, conversation.approvals, last);
  const nobodyLeft = conversation.approvals?.block?.requests.some((request) => request.taskId === task.localId && request.nobodyLeft);
  const approvalsChanged = () => { requests.refresh(); conversation.refresh(); };

  async function subscribe() {
    if (!task) return;
    setBusy("subscribe");
    try {
      await runResubscribe(task, { onUpdate: () => resource.refresh() });
      toast.success("Stream ended", { description: "SubscribeToTask finished; the task is up to date." });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The agent doesn't support resubscribing.");
    } finally {
      resource.refresh();
      setBusy(null);
    }
  }

  return (
    <Page
      detail
      size="wide"
      title={taskTitle(task, 200)}
      eyebrow={<StateChip state={task.state} />}
      description={
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="text-xs">{task.agentName}</span>
          <Identifier kind="task" value={task.taskId} head={13} />
          {task.contextId ? <Identifier kind="context" value={task.contextId} head={13} /> : <span className="text-xs">No context ID</span>}
        </span>
      }
      actions={
        <>
          {/* The way on comes first; when the notice below has it, this one steps back. */}
          <Link href={`/chat/${conversationKey(task)}`} onClick={() => upsertTask(task)} className={buttonVariants({ variant: attention?.yours || attention?.propose ? "outline" : "default" })}><MessageSquare /> Open in chat</Link>
          <Button variant="outline" onClick={resource.refresh}><RefreshCw /> Refresh</Button>
          {/* Only a running task can be followed live or canceled, so finished tasks don't show dead buttons. */}
          {active && task.canOperate && (
            <Button variant="outline" onClick={subscribe} disabled={busy !== null} title="Reconnect to the agent's live updates for this task">
              {busy === "subscribe" ? <Loader2 className="animate-spin" /> : <Radio />} Subscribe
            </Button>
          )}
          {active && task.canOperate && (
            <Button variant="destructive" onClick={() => setCancelSelection("current")} disabled={busy !== null}>
              <CircleStop /> Cancel task
            </Button>
          )}
        </>
      }
    >
      {resource.error && <Callout tone="danger" className="mb-4">{resource.error}</Callout>}
      {attention && <TaskAttention attention={attention} onOpen={() => upsertTask(task)} onPropose={() => setProposing(true)} />}
      {proposing && <RequestApprovalDialog taskId={task.localId} open onOpenChange={setProposing} onCreated={approvalsChanged} />}
      <DiscoveredTaskNotice task={task} />
      {cancelSelection && <CancelTasksDialog taskId={task.localId} selectRelated={cancelSelection === "related"} onClose={() => { setCancelSelection(null); resource.refresh(); }} onUpdated={(updated) => { upsertTask(updated); resource.refresh(); }} />}

      <div className="grid grid-cols-1 gap-4 2xl:grid-cols-3 2xl:items-start">
        <div className="space-y-4 2xl:col-span-2">
          <InfoCard label="History">
            <ul className="divide-y">
              {task.messages.map((message, index) => {
                const speaker = message.role === "user" ? personOf(message, viewer.userId) : undefined;
                const form = speaker && answeredForm(task.messages, index);
                return (
                  <li key={message.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
                      <span className="min-w-0 break-words">
                        <span className={cn("font-medium", speaker && "text-brand-text")}>{speaker?.name ?? task.agentName}</span>
                        {speaker?.approvalId && <span className="text-muted-foreground"> · <Link href={`/approvals/${speaker.approvalId}`} className="underline underline-offset-2 hover:text-foreground">by approval</Link></span>}
                        {message.origin === "agent-history" && <span className="text-muted-foreground"> · from the agent&apos;s history</span>}
                      </span>
                      <Identifier kind="message" value={message.id} head={8} />
                    </div>
                    <div className="flex flex-col gap-2 text-sm break-words">
                      {message.parts.map((part, position) => <BubblePart key={part.id ?? position} part={part} onUser={Boolean(speaker)} form={form} />)}
                    </div>
                  </li>
                );
              })}
              {task.messages.length === 0 && <li className="text-sm text-muted-foreground">No messages recorded.</li>}
            </ul>
          </InfoCard>

          <InfoCard label="Artifacts">
            <ul className="divide-y">
              {task.artifacts.map((artifact) => (
                <li key={artifact.artifactId} className="flex flex-wrap items-center gap-2 py-2.5 first:pt-0 last:pb-0">
                  <Chip>{artifact.parts[0]?.mediaType ?? "—"}</Chip>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] font-medium">{artifact.name ?? artifact.artifactId}</span>
                  <Identifier kind="artifact" value={artifact.artifactId} head={8} />
                  {!artifact.complete && <Pill tone="brand" dot live>Streaming</Pill>}
                  {artifact.parts.filter((part) => part.kind === "url" && typeof part.value === "string" && /^\/api\/artifacts\/[0-9a-f]{64}$/.test(part.value)).map((part) => (
                    <a key={part.id} href={String(part.value)} download={part.filename ?? "artifact"} className={buttonVariants({ variant: "outline", size: "xs" })}><Download /> Download</a>
                  ))}
                </li>
              ))}
              {task.artifacts.length === 0 && <li className="text-sm text-muted-foreground">{active ? "No artifacts yet." : "No artifacts."}</li>}
            </ul>
          </InfoCard>

          <ContextSiblings siblings={task.contextSiblings} contextId={task.contextId} agentId={task.agentId} />
          <RelatedTasks related={task.related} onCancelRelated={() => setCancelSelection("related")} />

          {task.kind !== "message" && <TaskAudit taskId={task.localId} />}
        </div>

        <div className="space-y-4">
          {task.kind !== "message" && <TaskOwnership taskId={task.localId} active={active} canOperate={task.canOperate === true} />}
          <InfoCard label="Status timeline">
            <ol className="space-y-2.5">
              {(task.transitions?.length ? task.transitions : [{ state: task.state, timestamp: task.updatedAt }]).map((item, index) => (
                <li key={`${item.state}-${index}`} className="flex items-center gap-2.5">
                  <StatusDot tone={STATE_TONE[stateName(item.state)] ?? "neutral"} />
                  <span className="flex-1 text-sm">{stateLabel(item.state)}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{formatDateTime(item.timestamp)}</span>
                </li>
              ))}
            </ol>
          </InfoCard>
          {task.kind !== "message" && <TaskApprovals taskId={task.localId} requests={requests.data?.decisions} error={requests.error} canRequest={active && task.canOperate === true && !nobodyLeft} onChanged={approvalsChanged} />}
          {task.kind !== "message" && <TaskNotes taskId={task.localId} canOperate={task.canOperate === true} />}
          <InfoCard label="Identifiers">
            <p className="text-muted-foreground mb-3 text-xs">
              IDs for this task. Tap the copy icon to copy a whole value. “A2A” IDs come from the protocol and match what the agent logs; “Taskbay only” IDs are Taskbay&apos;s own records.
            </p>
            <IdentifierList
              items={[
                { kind: "task", value: task.taskId },
                { kind: "context", value: task.contextId },
                { kind: "record", value: task.localId },
                { kind: "tenant", value: task.tenant },
              ]}
            />
            {task.artifacts.length > 0 && (
              <div className="mt-4 space-y-2 border-t pt-3">
                <Eyebrow>Artifacts ({task.artifacts.length})</Eyebrow>
                <IdentifierList items={task.artifacts.map((artifact) => ({ kind: "artifact" as const, value: artifact.artifactId, label: artifact.name ? `Artifact ID · ${artifact.name}` : undefined }))} />
              </div>
            )}
            {references.length > 0 && (
              <div className="mt-4 space-y-2 border-t pt-3">
                <Eyebrow>Referenced tasks ({references.length})</Eyebrow>
                <IdentifierList items={references.map((id) => ({ kind: "reference" as const, value: id, href: task.referenceLinks[id] ? `/tasks/${task.referenceLinks[id]}` : undefined }))} />
              </div>
            )}
            <p className="text-muted-foreground mt-4 border-t pt-3 text-xs">
              {task.messages.length} {task.messages.length === 1 ? "message" : "messages"}. Each message&apos;s ID is shown on it under History.
            </p>
          </InfoCard>
        </div>
      </div>
    </Page>
  );
}
