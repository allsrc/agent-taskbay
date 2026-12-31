import Link from "next/link";
import type { Route } from "next";
import { CircleHelp, ShieldAlert } from "lucide-react";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { Callout } from "@/components/patterns/data-display";
import { buttonVariants } from "@/components/ui/button";
import { whyNotYou } from "@/lib/approvals";
import { conversationKey } from "@/lib/conversations";
import { firstText, isActiveState, needsYou, stateName } from "@/shared/task-view";
import type { DurableTaskView } from "@/shared/task-types";

export interface Attention { title: string; text: string; /** It is this person's turn. */ yours: boolean; action?: { label: string; href: string } }

/** What a task waits for and who can settle it, or null when it waits for nobody. It words what the server answered in `approvals`. */
export function attentionOf(task: DurableTaskView, approvals: ConversationApprovals | undefined): Attention | null {
  if (task.kind === "message" || !isActiveState(task.state) || !approvals) return null;
  const { decisions, block } = approvals;
  const own = decisions.find((decision) => decision.taskId === task.localId);
  if (own) {
    const why = whyNotYou(own);
    return { title: why ? "Waiting for an approval" : "Waiting for your approval", text: `“${own.title}”${why ? `. ${why}` : ""}`, yours: !why, action: { label: why ? "Open approval" : "Review approval", href: `/approvals/${own.id}` } };
  }
  if (!needsYou(task.state)) return null;
  const access = stateName(task.state) === "AUTH_REQUIRED";
  const title = access ? "Waiting for access" : "Waiting for input";
  if (!task.canOperate) return { title, text: "Answering needs operate access to the agent.", yours: false };
  if (block) {
    const held = block.requests.find((request) => request.taskId === task.localId) ?? block.requests[0];
    const action = held && { label: "Open approval", href: `/approvals/${held.id}` };
    return block.kind === "approval_unanswered"
      // The agent's own request, once sent back, takes a new version; otherwise a reply can be proposed.
      ? { title: "Someone else must answer the agent", text: `You had a part in this work, and the agent did not get the approval it asked for. ${held?.status === "changes_requested" ? "You can submit a new version of its request." : "You can propose an answer with Request approval."}`, yours: false, action }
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
