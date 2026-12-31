import Link from "next/link";
import type { Route } from "next";
import { CircleHelp, ShieldAlert } from "lucide-react";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { Callout } from "@/components/patterns/data-display";
import { buttonVariants } from "@/components/ui/button";
import { whyNotYou } from "@/lib/approvals";
import { conversationKey } from "@/lib/conversations";
import { firstText, isActiveState, needsYou, stateName } from "@/shared/task-view";
import { useServerResource } from "@/lib/use-server-resource";
import type { DecisionDetail, DecisionRequestView, ExecutionStatus } from "@/shared/decision-types";
import type { DurableTaskView } from "@/shared/task-types";

/** The last approval of a task that was given, and how far its text got. */
export interface Delivery { id: string; status: ExecutionStatus | undefined }

/** Follows the approval that a waiting task was just given, until its text reached the agent. Undefined while that is not known yet. */
export function useDelivery(task: DurableTaskView | undefined, { data, error }: { data?: { decisions: DecisionRequestView[] }; error?: string }): Delivery | null | undefined {
  // The newest comes first. An older one was followed by another question.
  const newest = task && needsYou(task.state) ? data?.decisions[0] : undefined;
  const id = newest?.status === "approved" ? newest.id : null;
  const detail = useServerResource<DecisionDetail>(id && `/api/decisions/${encodeURIComponent(id)}`);
  if (!id) return data || error ? null : undefined;
  if (!detail.data) return detail.error ? null : undefined;
  return { id, status: detail.data.executions[0]?.status };
}

export interface Attention { title: string; text: string; /** It is this person's turn. */ yours: boolean; action?: { label: string; href: string } }

/** What a task waits for and who can settle it, or null when it waits for nobody. It words what the server answered in `approvals` and `delivery`. */
export function attentionOf(task: DurableTaskView, approvals: ConversationApprovals | undefined, delivery: Delivery | null | undefined): Attention | null {
  if (task.kind === "message" || !isActiveState(task.state) || !approvals) return null;
  const { decisions, block } = approvals;
  const own = decisions.find((decision) => decision.taskId === task.localId);
  if (own) {
    const why = whyNotYou(own);
    return { title: why ? "Waiting for an approval" : "Waiting for your approval", text: `“${own.title}”${why ? `. ${why}` : ""}`, yours: !why, action: { label: why ? "Open approval" : "Review approval", href: `/approvals/${own.id}` } };
  }
  if (!needsYou(task.state) || delivery === undefined) return null;
  if (delivery?.status === "pending" || delivery?.status === "dispatching")
    return { title: "Approved", text: "The approved answer is on its way to the agent.", yours: false, action: { label: "Open approval", href: `/approvals/${delivery.id}` } };
  const access = stateName(task.state) === "AUTH_REQUIRED";
  const title = access ? "Waiting for access" : "Waiting for input";
  if (!task.canOperate) return { title, text: "Answering needs operate access to the agent.", yours: false };
  if (block?.kind === "approval_unknown") return { title, text: "The agent's answer to your last message was lost, and it may have asked for an approval. Taskbay reads the task again in a moment.", yours: false };
  if (block) {
    const held = block.requests.find((request) => request.taskId === task.localId) ?? block.requests[0];
    const action = held && { label: "Open approval", href: `/approvals/${held.id}` };
    return block.kind === "approval_unanswered"
      // The agent's own request, once sent back, takes a new version; otherwise a reply can be proposed.
      ? { title: "Someone else must answer the agent", text: `You had a part in this work, and ${held?.status === "approved" ? "the approved answer did not reach the agent" : "the agent did not get the approval it asked for"}. ${held?.status === "changes_requested" ? "You can submit a new version of its request." : "You can propose an answer with Request approval."}`, yours: false, action }
      : { title, text: "Another approval in this conversation has to be decided first.", yours: false, action };
  }
  const last = task.messages.at(-1);
  const question = last?.role === "agent" ? firstText([last]) : undefined;
  return { title: access ? "Waiting for you to give the agent access" : "Waiting for your input", text: question ?? "The agent's question is in the chat.", yours: true, action: { label: "Answer in chat", href: `/chat/${conversationKey(task)}` } };
}

/** At the top of a task: what it waits for, with the way to settle it. */
export function TaskAttention({ attention: { title, text, yours, action }, onOpen }: { attention: Attention; onOpen?: () => void }) {
  return (
    <Callout tone={yours ? "warning" : "info"} icon={action?.href.startsWith("/approvals/") ? ShieldAlert : CircleHelp} title={title} className="mb-4">
      <p className="line-clamp-3 break-words whitespace-pre-wrap">{text}</p>
      {action && <Link href={action.href as Route} onClick={onOpen} className={buttonVariants({ size: "sm", variant: yours ? "default" : "outline", className: "mt-2.5" })}>{action.label}</Link>}
    </Callout>
  );
}
