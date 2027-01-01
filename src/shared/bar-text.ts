import type { BarReason, ReviewerStanding } from "./decision-types";

/** What helps when nobody is left who may approve a request or answer the agent: everyone who may operate it had a part in the work. */
export const startOver = (first: "Reject it" | "Withdraw it" | "Cancel the task") => `${first} and start a new conversation, or have an administrator give somebody else access to the agent.`;

const PART: Record<BarReason, string> = {
  requester: "You opened this request",
  author: "You wrote this version",
  starter: "You started this work",
  sender: "You wrote in the conversation that led to this request",
};

/** Why someone may not decide, and who can or what helps. The same words for the server's errors and for every screen. */
export function barText({ barred, likely, nobodyLeft }: { barred: BarReason } & Pick<ReviewerStanding, "likely" | "nobodyLeft">): string {
  const part = barred === "starter" && likely ? "You may have started this work" : PART[barred];
  const own = barred === "requester";
  return nobodyLeft ? `${part}, and nobody is left who may approve it. ${startOver(own ? "Withdraw it" : "Reject it")}`
    : `${part}, so someone else must decide it.${own ? " You can withdraw it." : ""}`;
}

/** Why someone who may decide may not change the text: it would reach the other work like a message of theirs. */
export const NO_EDIT_TEXT = "You cannot change the text: other work that you had a part in waits for an approval in this conversation, or may wait for one. You can approve it as it is, reject it, or ask for changes.";

/** The ordinary case. */
export const BAR_TEXT: Record<BarReason, string> = { requester: barText({ barred: "requester" }), author: barText({ barred: "author" }), starter: barText({ barred: "starter" }), sender: barText({ barred: "sender" }) };
