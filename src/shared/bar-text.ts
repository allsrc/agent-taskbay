import type { BarReason } from "./decision-types";

/** Why someone else must decide. One text per reason, for the server's errors and for every screen. */
export const BAR_TEXT: Record<BarReason, string> = {
  requester: "You opened this request, so someone else must decide it. You can withdraw it.",
  author: "You wrote this version, so someone else must decide it.",
  starter: "You started this work, so someone else must decide it.",
  sender: "You wrote in the conversation that led to this request, so someone else must decide it.",
};
