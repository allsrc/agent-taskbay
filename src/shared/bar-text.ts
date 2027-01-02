import type { BarReason, ReviewerStanding } from "./decision-types";
import { isolate } from "./isolate";

/** What helps when nobody is left who may approve a request or answer the agent: everyone who may operate it had a part in the work. */
export const startOver = (first: "Reject it" | "Withdraw it" | "Cancel the task") => `${first} and start a new conversation, or have an administrator give somebody else access to the agent.`;

const PART: Record<BarReason, string> = {
  requester: "You opened this request",
  author: "You wrote this version",
  starter: "You started this work",
  sender: "You wrote in the conversation that led to this request",
};

/** Why nobody can decide a request although somebody could, if it were opened again without the assignment. Follows "it is" or "the request is". */
const assignedAway = (assignedTo: string) => `assigned to ${isolate(assignedTo)}, who can no longer decide it.`;
const ASK_AGAIN = "request the approval again.";

/** Why someone may not decide, and who can or what helps. The same words for the server's errors and for every screen. */
export function barText({ barred, likely, nobodyLeft, assignedTo }: { barred: BarReason } & Pick<ReviewerStanding, "likely" | "nobodyLeft" | "assignedTo">): string {
  const part = barred === "starter" && likely ? "You may have started this work" : PART[barred];
  const own = barred === "requester";
  if (nobodyLeft && assignedTo) return `${part}, and ${own ? "it" : "the request"} is ${assignedAway(assignedTo)} ${own ? "Withdraw it" : "Reject it"} and ${ASK_AGAIN}`;
  return nobodyLeft ? `${part}, and nobody is left who may approve it. ${startOver(own ? "Withdraw it" : "Reject it")}`
    : `${part}, so someone else must decide it.${own ? " You can withdraw it." : ""}`;
}

/** The same for someone who had no part in the work, when nobody may decide the request. */
export function stuckText({ assignedTo, mayReject }: Pick<ReviewerStanding, "assignedTo" | "mayReject">): string {
  // Whoever asks again cannot approve that either, so it should be somebody who could not anyway.
  if (assignedTo) return `This request is ${assignedAway(assignedTo)} ${mayReject ? "Reject it" : "Someone who can work with the agent can reject it"}, and let someone who had a part in the work ${ASK_AGAIN}`;
  return `Nobody is left who may approve it. ${mayReject ? startOver("Reject it") : "An administrator can give somebody else access to the agent."}`;
}

/** The same for a request that was sent back, when nobody could decide its new version. `fromPerson`: a person opened it, so that one can withdraw it. */
export function stuckRevisionText({ assignedTo, mayReject, fromPerson }: Pick<ReviewerStanding, "assignedTo" | "mayReject"> & { fromPerson: boolean }): string {
  if (!assignedTo) return `A reviewer asked for changes, and nobody is left who may approve a new version. ${startOver(mayReject ? "Withdraw it" : "Cancel the task")}`;
  return `A reviewer asked for changes, and the request is ${assignedAway(assignedTo)} ${mayReject ? `Withdraw it and ${ASK_AGAIN}` : fromPerson ? `Whoever opened it can withdraw it and ${ASK_AGAIN}` : "Cancel the task and start a new conversation."}`;
}

/** Why someone who may decide may not change the text. It goes to the whole conversation, like a chat message, and there this person has to wait. */
export const NO_EDIT_TEXT = "You cannot change this text. It goes to a conversation where other work that you had a part in waits for an approval, or where the answer to your last message was lost. You can approve it as it is, reject it, or ask for changes.";

/** Why nobody can answer the agent with the values of a proposal, changed or not: a new version keeps the form of the one before. */
export const OTHER_FORM_TEXT = "Its form is not the one that the agent asks for now. Reject it and propose again.";

/** The ordinary case. */
export const BAR_TEXT: Record<BarReason, string> = { requester: barText({ barred: "requester" }), author: barText({ barred: "author" }), starter: barText({ barred: "starter" }), sender: barText({ barred: "sender" }) };
