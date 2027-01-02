import Link from "next/link";
import type { Route } from "next";
import { CircleHelp, ShieldAlert } from "lucide-react";
import { isOnItsWay, type LastApproval } from "@/components/approvals/use-last-approval";
import { askedFor, whatBecameOf, type ConversationApprovals } from "@/components/chat/composer-state";
import { Callout } from "@/components/patterns/data-display";
import { Button, buttonVariants } from "@/components/ui/button";
import { whyNotYou } from "@/lib/approvals";
import { conversationKey } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { startOver } from "@/shared/bar-text";
import { isolate } from "@/shared/isolate";
import { firstText, isActiveState, needsYou, stateName } from "@/shared/task-view";
import type { DurableTaskView } from "@/shared/task-types";

interface AttentionLink { label: string; href: string }
export interface Attention {
  title: string; text: string; /** The text is the agent's own question. */ quoted?: boolean; /** It is this person's turn. */ yours: boolean;
  action?: AttentionLink;
  /** What led here, beside the way on. */
  background?: AttentionLink;
  /** The way on is a reply that someone else approves. */
  propose?: boolean;
}

/** What a task waits for and who can settle it, or null when it waits for nobody. It words what the server answered in `approvals` and `last`. */
export function attentionOf(task: DurableTaskView, approvals: ConversationApprovals | undefined, last: LastApproval | null | undefined): Attention | null {
  if (task.kind === "message" || !isActiveState(task.state) || !approvals) return null;
  const { decisions, block } = approvals;
  const own = decisions.find((decision) => decision.taskId === task.localId);
  if (own) {
    const why = whyNotYou(own);
    return { title: why ? "Waiting for an approval" : "Waiting for your approval", text: `“${isolate(own.title)}”${why ? `. ${why}` : ""}`, yours: !why, action: { label: why ? "Open approval" : "Review approval", href: `/approvals/${own.id}` } };
  }
  if (!needsYou(task.state) || last === undefined) return null;
  if (last && isOnItsWay(last))
    return { title: "Approved", text: "The approved answer is on its way to the agent.", yours: false, action: { label: "Open approval", href: `/approvals/${last.id}` } };
  const access = stateName(task.state) === "AUTH_REQUIRED";
  const title = access ? "Waiting for access" : "Waiting for input";
  if (!task.canOperate) return { title, text: "Answering needs operate access to the agent.", yours: false };
  if (block?.kind === "approval_unknown") return { title, yours: false,
    text: `The agent's answer to your last message was lost, and it may have asked for an approval. ${block.readAgain ? "Taskbay reads the task again in a moment." : "Ask someone else who can work with the agent to answer, or start a new conversation."}` };
  if (block) {
    const held = block.requests.find((request) => request.taskId === task.localId) ?? block.requests[0];
    const action = held && { label: "Open approval", href: `/approvals/${held.id}` };
    if (block.kind !== "approval_unanswered") return { title, text: "Another approval in this conversation has to be decided first.", yours: false, action };
    const delivery = held && last?.id === held.id ? last.delivery : undefined;
    const ended = held?.status !== "approved" ? "the agent did not get the approval it asked for" : delivery === "failed" ? "the approved answer did not reach the agent"
      : delivery === "uncertain" ? "Taskbay can't tell whether the approved answer reached the agent" : "the approved answer is not known to have reached the agent";
    // The agent's own request, once sent back, takes a new version; otherwise a reply can be proposed. Both need somebody to approve them.
    const propose = held?.status !== "changes_requested" && !held?.nobodyLeft;
    return { title: held?.nobodyLeft ? "Nobody is left who may answer the agent" : "Someone else must answer the agent", yours: false, action, propose,
      text: `You had a part in this work, and ${ended}. ${held?.nobodyLeft ? startOver("Cancel the task") : propose ? "You can propose a reply that someone else approves." : "You can submit a new version of its request."}` };
  }
  const answer = { label: "Answer in chat", href: `/chat/${conversationKey(task)}` };
  // The agent's words still ask for the approval that it did not get.
  if (last && last.delivery !== "succeeded" && askedFor(task, [], false) === "approval")
    return { title: "Waiting for your input", text: `${whatBecameOf(last)} ${last.delivery === "uncertain" ? "Look at what the agent did before you answer." : "The agent still waits for an answer."}`, yours: true, action: answer, background: { label: "Open approval", href: `/approvals/${last.id}` } };
  const said = task.messages.at(-1);
  const question = said?.role === "agent" ? firstText([said]) : undefined;
  return { title: access ? "Waiting for you to give the agent access" : "Waiting for your input", text: question ?? "The agent's question is in the chat.", ...(question ? { quoted: true } : {}), yours: true, action: answer };
}

/** At the top of a task: what it waits for, with the way to settle it. */
export function TaskAttention({ attention: { title, text, quoted, yours, action, background, propose }, onOpen, onPropose }: { attention: Attention; onOpen?: () => void; onPropose?: () => void }) {
  return (
    <Callout tone={yours ? "warning" : "info"} icon={action?.href.startsWith("/approvals/") ? ShieldAlert : CircleHelp} title={title} className="mb-4">
      {/* A question of the agent can be long; Taskbay's own words say what helps, so they are never cut. */}
      <p dir={quoted ? "auto" : undefined} className={cn("break-words whitespace-pre-wrap", quoted && "own-box [unicode-bidi:plaintext]", yours && "line-clamp-3")}>{text}</p>
      {(action || propose) && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          {propose && onPropose && <Button size="sm" onClick={onPropose}>Propose a reply</Button>}
          {action && <Link href={action.href as Route} onClick={onOpen} className={buttonVariants({ size: "sm", variant: yours ? "default" : "outline" })}>{action.label}</Link>}
          {background && <Link href={background.href as Route} className={buttonVariants({ size: "sm", variant: "outline" })}>{background.label}</Link>}
        </div>
      )}
    </Callout>
  );
}
