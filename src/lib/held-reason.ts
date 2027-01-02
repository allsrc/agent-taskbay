const HELD: Record<string, string> = { approval_open: "an approval opened first", approval_unknown: "the answer to the message before it was lost", sender_not_permitted: "the sender lost access to this agent" };

/**
 * Why Taskbay itself held a message back, or undefined when it did not. An approved text is not held because of an approval that opened
 * beside it, but when the agent asks something else than what it answers, be that another approval or a plain question.
 */
export const heldReason = (errorKind: string | undefined, approvedText: boolean): string | undefined =>
  approvedText && errorKind === "approval_open" ? "something else was asked first" : HELD[errorKind ?? ""];
