import type { AgentStatus } from "@/shared/agent-status";
import { isA2uiPart } from "@/shared/a2ui";
import { NOTHING_TO_READ, type ApprovalBlock } from "@/shared/approval-block";
import { startOver } from "@/shared/bar-text";
import type { DecisionRequestView, DecisionStatus } from "@/shared/decision-types";
import { isOnItsWay, type LastApproval } from "@/components/approvals/use-last-approval";
import { whyNotYou } from "@/lib/approvals";
import { APPROVAL_REQUEST_MEDIA_TYPE, quickReplies } from "@/lib/chat-activity";
import { isolate } from "@/shared/isolate";
import { formFromPart } from "@/shared/structured-form";
import { needsYou, stateName } from "@/shared/task-view";
import type { ThreadMessage, TrackedTask } from "@/shared/task-types";

/** `GET /api/decisions?conversationOf=`: the open requests of a conversation, and why this person may not send there now. */
export interface ConversationApprovals { decisions: DecisionRequestView[]; block: ApprovalBlock | null }

/** What a waiting task shows to answer it with, so the hint never points at something that is not there. */
export type Asked = "options" | "form" | "interface" | "approval" | "authorization" | "reply";

export function askedFor(task: { state: string; messages: ThreadMessage[] }, extensions: readonly string[], a2ui: boolean): Asked | null {
  if (!needsYou(task.state)) return null;
  if (stateName(task.state) === "AUTH_REQUIRED") return "authorization";
  const last = task.messages.at(-1);
  if (last?.role !== "agent" || !last.fromStatus) return "reply";
  if (last.parts.some((part) => part.mediaType === APPROVAL_REQUEST_MEDIA_TYPE)) return "approval";
  if (last.parts.some((part) => formFromPart(part, extensions))) return "form";
  if (a2ui && last.parts.some(isA2uiPart)) return "interface";
  return quickReplies(last).length ? "options" : "reply";
}

const HINT: Record<Asked, string> = {
  options: "Pick an option above, or write a reply…",
  form: "Fill in the form above, or write a reply…",
  interface: "Use the agent's controls above, or write a reply…",
  approval: "The agent asked for an approval. Write a reply…",
  authorization: "Reply here once you have given the agent access…",
  reply: "Reply to the agent…",
};

export interface LockLink { label: string; approvalId: string }
/** Why nothing can be sent from here, with the ways on that this person has. */
export interface ComposerLock {
  kind: "read_only" | "agent_gone" | "agent_unsupported" | ApprovalBlock["kind"];
  title: string;
  text: string;
  /** The approval to open. `primary` when this person may decide it. */
  approval?: LockLink & { primary: boolean };
  /** The task whose agent waits: a reply can be proposed for it, or it can be canceled. */
  taskId?: string;
  canPropose?: boolean;
}
/** Said above the box: what became of the approval that the agent waits for. */
export interface ComposerNotice { text: string; approvalId: string }
export type ComposerState = { mode: "open"; hint?: string; notice?: ComposerNotice } | { mode: "wait"; hint: string } | { mode: "locked"; lock: ComposerLock };

export interface ComposerFacts {
  /** `gone`: the agent is no longer in the list. */
  agent: AgentStatus | "gone";
  /** Whether this person may send something from here. Undefined until the agent list has arrived. */
  canOperate: boolean | undefined;
  approvals: ConversationApprovals | undefined;
  /** The newest approval of `target`, once it is closed. Undefined while that is not known yet. */
  last?: LastApproval | null;
  target: Pick<TrackedTask, "state" | "messages"> | undefined;
  extensions: readonly string[];
  a2ui: boolean;
}

const NOT_GIVEN: Record<DecisionStatus, string> = {
  pending: "", rejected: "The approval was rejected.", expired: "The approval expired.", superseded: "The approval was replaced.",
  changes_requested: "The approval was sent back for changes.", approved: "The approved answer is not known to have reached the agent.",
};

function approvalLock({ decisions, block }: ConversationApprovals, last: LastApproval | null | undefined): ComposerLock | null {
  if (!block) return null;
  if (block.kind === "approval_unknown") return { kind: block.kind, title: "The agent's answer to your last message was lost",
    text: `It may have asked for an approval. ${block.readAgain ? "You can go on here once Taskbay has read the task again, usually within a minute." : NOTHING_TO_READ}` };
  const [first] = block.requests;
  if (block.kind === "approval_unanswered") {
    // One task at a time: the text, the link and the actions are all about the first. The next one follows once it is settled.
    const others = block.requests.length + block.hidden - 1;
    return {
      kind: block.kind, title: first?.nobodyLeft ? "Nobody is left who may answer the agent" : "Someone else must answer the agent",
      text: `You had a part in this work.${first ? ` ${whatBecameOf(first.id === last?.id ? last : first)}` : ""}${first?.nobodyLeft ? ` ${startOver("Cancel the task")}` : ""}${first && others > 0 ? ` ${others} more ${others === 1 ? "task waits" : "tasks wait"} here in the same way.` : ""}`,
      // A request that was sent back is still the agent's own: a new version of it is the only proposal the server takes.
      ...(first ? { approval: { label: "Open approval", approvalId: first.id, primary: false }, taskId: first.taskId, canPropose: first.status !== "changes_requested" && !first.nobodyLeft } : {}),
    };
  }
  const title = "This conversation is waiting for an approval";
  if (!first) return { kind: block.kind, title, text: "It is for a task you cannot see. Someone with access must decide it." };
  // The one this person can do something about comes first.
  const standing = (id: string) => decisions.find((decision) => decision.id === id)?.viewer;
  const shown = block.requests.find((request) => standing(request.id)?.mayDecide) ?? first;
  const viewer = standing(shown.id);
  const others = block.requests.length + block.hidden - 1;
  const why = whyNotYou({ status: shown.status, viewer }) ?? "Nothing else is sent until it is decided.";
  return {
    kind: block.kind, title, text: `“${isolate(shown.title)}”. ${why}${others > 0 ? ` ${others} more ${others === 1 ? "approval is" : "approvals are"} open here.` : ""}`,
    approval: { label: viewer?.mayDecide ? "Review approval" : "Open approval", approvalId: shown.id, primary: Boolean(viewer?.mayDecide) },
  };
}

/** What became of an approval that the agent has no use of, in one sentence. */
export const whatBecameOf = ({ title, status, delivery }: Omit<LastApproval, "id">) => `“${isolate(title)}”: ${delivery === "failed" ? "The approved answer could not be delivered."
  : delivery === "uncertain" ? "Taskbay can't tell whether the approved answer arrived." : NOT_GIVEN[status]}`;

/** A person who may answer can do so also after an approval, so they read what became of it first. */
function noticeOf(last: LastApproval | null | undefined, asked: Asked | null | undefined): ComposerNotice | undefined {
  if (!last) return undefined;
  if (isOnItsWay(last)) return { approvalId: last.id, text: "The approved answer is on its way to the agent. Write only if you have something to add." };
  const lost = last.delivery === "failed" || last.delivery === "uncertain";
  if (!lost && (asked !== "approval" || last.status === "approved")) return undefined;
  return { approvalId: last.id, text: `${whatBecameOf(last)} ${last.delivery === "uncertain" ? "Check the task before you answer." : "You can answer the agent here."}` };
}

/** What the message box offers now. It only words what the server answered: whether a message is accepted is never worked out here. */
export function composerState({ agent, canOperate, approvals, last, target, extensions, a2ui }: ComposerFacts): ComposerState {
  if (agent === "gone") return { mode: "locked", lock: { kind: "agent_gone", title: "This agent is no longer available", text: "It was removed, or you lost access to it. You can still read the conversation." } };
  if (canOperate === false) return { mode: "locked", lock: { kind: "read_only", title: "You can read here, but not send", text: "Sending here needs operate access to the agent. An administrator can grant it." } };
  if (agent === "no_supported_interface") return { mode: "locked", lock: { kind: "agent_unsupported", title: "Taskbay cannot talk to this agent", text: "" } };
  const lock = approvals && approvalLock(approvals, last);
  if (lock) return { mode: "locked", lock };
  if (agent === "checking") return { mode: "wait", hint: "Waiting for the agent's card…" };
  const asked = target && askedFor(target, extensions, a2ui);
  // Between the decision and its delivery the box would look as if the agent still waited for an answer.
  if (asked === "approval" && last === undefined) return { mode: "wait", hint: "Checking what became of the approval…" };
  const notice = noticeOf(last, asked);
  return { mode: "open", ...(notice ? { notice } : {}), hint: isOnItsWay(last) ? "Add something to the approved answer…" : asked ? HINT[asked] : target ? "Send more input to the running task. The agent decides whether to use it." : undefined };
}

/**
 * A restart cancels its own task, which ends that task's approval, and then sends to the same conversation. An approval of another task
 * there would refuse that second step after the first one is done, and so would a lost answer.
 */
export const restartHeld = (block: ApprovalBlock | null | undefined, task: Pick<TrackedTask, "localId">) =>
  Boolean(block && (block.kind === "approval_unknown" || block.hidden > 0 || block.requests.some((request) => request.taskId !== task.localId)));
