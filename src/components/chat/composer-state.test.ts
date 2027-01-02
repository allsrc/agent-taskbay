import { describe, expect, it } from "vitest";
import { askedFor, composerState, restartHeld, type ComposerFacts, type ConversationApprovals } from "@/components/chat/composer-state";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "@/lib/chat-activity";
import { A2UI_MEDIA_TYPES } from "@/shared/a2ui";
import type { ApprovalBlock } from "@/shared/approval-block";
import { BAR_TEXT } from "@/shared/bar-text";
import type { DecisionRequestView, ReviewerStanding } from "@/shared/decision-types";
import { STRUCTURED_FORM_EXTENSION_URI, STRUCTURED_FORM_MEDIA_TYPE } from "@/shared/structured-form";
import type { ThreadMessage } from "@/shared/task-types";

const waiting = (id: string, status: ApprovalBlock["requests"][number]["status"] = "pending") => ({ id, taskId: `task-${id}`, title: `Delete ${id}`, status, expiresAt: "2030-01-01T00:00:00Z" });
const open = (standings: Record<string, Partial<ReviewerStanding>>, hidden = 0): ConversationApprovals => ({
  block: { kind: "approval_open", requests: Object.keys(standings).map((id) => waiting(id)), hidden },
  decisions: Object.entries(standings).map(([id, viewer]) => ({ id, viewer: { mayDecide: false, mayReject: false, barred: null, ...viewer } }) as DecisionRequestView),
});
const unanswered = (status: ApprovalBlock["requests"][number]["status"]): ConversationApprovals => ({ decisions: [], block: { kind: "approval_unanswered", requests: [waiting("a", status)], hidden: 0 } });
const facts: ComposerFacts = { agent: "ready", canOperate: true, approvals: { decisions: [], block: null }, last: null, target: undefined, extensions: [], a2ui: false };
const lock = (extra: Partial<ComposerFacts>) => {
  const state = composerState({ ...facts, ...extra });
  if (state.mode !== "locked") throw new Error(`expected a lock, got ${state.mode}`);
  return state.lock;
};
const asks = (mediaType: string, value: unknown): { state: string; messages: ThreadMessage[] } => ({ state: "TASK_STATE_INPUT_REQUIRED",
  messages: [{ id: "m", role: "agent", fromStatus: true, timestamp: "", parts: [{ id: "p", kind: "data", mediaType, value }] }] });
const form = { title: "Deploy", schema: { type: "object", properties: { env: { type: "string" } } } };

describe("the message box while an approval is open", () => {
  it("offers a review to someone who may decide", () => {
    expect(lock({ approvals: open({ a: { mayDecide: true } }) })).toMatchObject({ kind: "approval_open", title: "This conversation is waiting for an approval",
      approval: { label: "Review approval", approvalId: "a", primary: true } });
  });
  it("tells a barred person why, and leads to the approval without promising a review", () => {
    const barred = lock({ approvals: open({ a: { barred: "starter", mayReject: true } }) });
    expect(barred.text).toContain(BAR_TEXT.starter);
    expect(barred.approval).toEqual({ label: "Open approval", approvalId: "a", primary: false });
  });
  it("leads with the approval this person can decide and counts the others", () => {
    const several = lock({ approvals: open({ a: { barred: "sender" }, b: { mayDecide: true } }, 1) });
    expect(several.approval?.approvalId).toBe("b");
    expect(several.text).toContain("2 more approvals are open here.");
  });
  it("names no approval that this person cannot see", () => {
    const hidden = lock({ approvals: open({}, 1) });
    expect(hidden.approval).toBeUndefined();
    expect(hidden.text).toContain("a task you cannot see");
  });
});

describe("the message box after an approval that was not given", () => {
  it("lets a person who had a part propose a reply or cancel", () => {
    expect(lock({ approvals: { decisions: [], block: { kind: "approval_unknown", requests: [], hidden: 0 } } })).toMatchObject({ kind: "approval_unknown", title: "The agent's answer to your last message was lost" });
    expect(lock({ approvals: unanswered("expired") })).toMatchObject({ kind: "approval_unanswered", title: "Someone else must answer the agent",
      text: "You had a part in this work. “Delete a”: The approval expired.", taskId: "task-a", canPropose: true });
  });
  it("says after a lost answer whether the conversation opens again by itself, and what helps if not", () => {
    const text = (readAgain: boolean) => lock({ approvals: { decisions: [], block: { kind: "approval_unknown", requests: [], hidden: 0, readAgain } } }).text;
    expect(text(true)).toContain("once Taskbay has read the task again");
    expect(text(false)).toBe("It may have asked for an approval. Start a new conversation, or ask someone else who can work with the agent to write here.");
  });
  it("leads to the agent's own request when it was sent back, because the server refuses a second one", () => {
    expect(lock({ approvals: unanswered("changes_requested") })).toMatchObject({ canPropose: false, approval: { approvalId: "a" } });
  });
  it("says so when nobody is left who may answer or approve, and offers no proposal that could never be approved", () => {
    const stuck = (status: "rejected" | "approved"): ConversationApprovals => ({ decisions: [], block: { kind: "approval_unanswered", requests: [{ ...waiting("a", status), nobodyLeft: true }], hidden: 0 } });
    expect(lock({ approvals: stuck("rejected") })).toMatchObject({ title: "Nobody is left who may answer the agent", canPropose: false, taskId: "task-a",
      text: "You had a part in this work. “Delete a”: The approval was rejected. Cancel the task and start a new conversation, or have an administrator give somebody else access to the agent." });
    expect(lock({ approvals: open({ a: { barred: "starter", nobodyLeft: true } }) }).text).toContain("nobody is left who may approve it. Reject it and start a new conversation");
  });
  it("speaks of one task when several wait, so the text and the actions belong together", () => {
    const two = lock({ approvals: { decisions: [], block: { kind: "approval_unanswered", requests: [waiting("a", "expired"), waiting("b", "changes_requested")], hidden: 0 } } });
    expect(two).toMatchObject({ taskId: "task-a", canPropose: true, approval: { approvalId: "a" } });
    expect(two.text).toContain("“Delete a”: The approval expired. 1 more task waits here in the same way.");
  });
});

describe("the message box without a block", () => {
  it("is open, also while the server has not answered yet", () => {
    expect(composerState(facts)).toEqual({ mode: "open", hint: undefined });
    expect(composerState({ ...facts, approvals: undefined })).toMatchObject({ mode: "open" });
  });
  it("says so when the person may only read, before anything about approvals", () => {
    expect(lock({ canOperate: false, approvals: open({ a: { mayDecide: true } }) }).kind).toBe("read_only");
  });
  it("is closed for an agent that is gone or cannot be used, and waits for one that is being checked", () => {
    expect(lock({ agent: "gone", canOperate: undefined }).kind).toBe("agent_gone");
    expect(lock({ agent: "no_supported_interface" }).kind).toBe("agent_unsupported");
    expect(composerState({ ...facts, agent: "checking", canOperate: undefined }).mode).toBe("wait");
    expect(composerState({ ...facts, agent: "unreachable" }).mode).toBe("open");
  });
});

describe("the message box after an approval that is closed", () => {
  const target = asks(APPROVAL_REQUEST_MEDIA_TYPE, {}), last = { id: "a", title: "Delete it" };
  const box = (extra: Partial<ComposerFacts>) => composerState({ ...facts, target, ...extra });
  it("says that an approved answer is on its way, so nobody sends a second one unknowingly", () => {
    for (const delivery of ["pending", "dispatching"] as const)
      expect(box({ last: { ...last, status: "approved", delivery } })).toEqual({ mode: "open", hint: "Add something to the approved answer…",
        notice: { approvalId: "a", text: "The approved answer is on its way to the agent. Write only if you have something to add." } });
    // Also when a person asked for the approval of an ordinary reply.
    expect(box({ target: asks("application/json", { question: "Which?" }), last: { ...last, status: "approved", delivery: "pending" } })).toHaveProperty("notice");
  });
  it("waits until it is known what became of the approval", () => {
    expect(box({ last: undefined }).mode).toBe("wait");
    expect(box({ last: undefined, target: asks("application/json", { question: "Which?" }) }).mode, "an ordinary question").toBe("open");
  });
  it("says why the agent still waits", () => {
    const text = (extra: Partial<ComposerFacts>) => { const state = box(extra); return state.mode === "open" ? state.notice?.text : state.mode; };
    expect(text({ last: { ...last, status: "rejected" } })).toBe("“Delete it”: The approval was rejected. You can answer the agent here.");
    expect(text({ last: { ...last, status: "approved", delivery: "failed" } })).toContain("could not be delivered");
    expect(text({ last: { ...last, status: "approved", delivery: "uncertain" } })).toContain("can't tell whether");
    expect(text({ last: { ...last, status: "approved", delivery: "succeeded" } }), "the agent asked again").toBeUndefined();
    expect(text({ target: asks("application/json", { question: "Which?" }), last: { ...last, status: "rejected" } }), "the question is the agent's own").toBeUndefined();
    expect(text({ last: null })).toBeUndefined();
  });
  it("leaves the word to the lock while the person may not answer", () => {
    expect(lock({ target, last: { ...last, status: "rejected" }, approvals: unanswered("rejected") }).kind).toBe("approval_unanswered");
    for (const [delivery, text] of [["failed", "could not be delivered"], ["uncertain", "can't tell whether the approved answer arrived"]] as const)
      expect(lock({ target, last: { ...last, status: "approved", delivery }, approvals: unanswered("approved") }).text).toContain(text);
    expect(lock({ last: { ...last, id: "b", status: "approved", delivery: "failed" }, approvals: unanswered("approved") }).text, "another approval").toContain("The approved answer is not known to have reached the agent.");
  });
});

describe("the hint", () => {
  const extensions = [STRUCTURED_FORM_EXTENSION_URI];
  it.each([
    ["options", asks("application/json", { options: ["Yes", "No"] }), "Pick an option above"],
    ["form", asks(STRUCTURED_FORM_MEDIA_TYPE, form), "Fill in the form above"],
    ["interface", asks(A2UI_MEDIA_TYPES[0], []), "Use the agent's controls above"],
    ["approval", asks(APPROVAL_REQUEST_MEDIA_TYPE, {}), "The agent asked for an approval"],
    ["reply", asks("application/json", { question: "Which one?" }), "Reply to the agent"],
    ["authorization", { ...asks("application/json", { options: ["Yes"] }), state: "TASK_STATE_AUTH_REQUIRED" }, "once you have given the agent access"],
  ] as const)("points at the %s that is shown", (asked, target, hint) => {
    expect(askedFor(target, extensions, true)).toBe(asked);
    const state = composerState({ ...facts, target, extensions, a2ui: true });
    expect(state.mode === "open" && state.hint).toContain(hint);
  });
  it("does not point at a form or controls that this agent did not announce", () => {
    expect(askedFor(asks(STRUCTURED_FORM_MEDIA_TYPE, form), [], false)).toBe("reply");
    expect(askedFor(asks(A2UI_MEDIA_TYPES[0], []), [], false)).toBe("reply");
  });
  it("does not call input to a running task a reply", () => {
    const state = composerState({ ...facts, target: { state: "TASK_STATE_WORKING", messages: [] } });
    expect(state.mode === "open" && state.hint).toContain("running task");
  });
});

describe("a restart", () => {
  it("is held only by an approval that canceling its own task does not end", () => {
    const { block } = open({ a: {} });
    expect(restartHeld(block, { localId: "task-a" })).toBe(false);
    expect(restartHeld(block, { localId: "task-b" })).toBe(true);
    expect(restartHeld(open({}, 1).block, { localId: "task-a" })).toBe(true);
    expect(restartHeld(null, { localId: "task-a" })).toBe(false);
    expect(restartHeld({ kind: "approval_unknown", requests: [], hidden: 0 }, { localId: "task-a" })).toBe(true);
  });
});
