import { describe, expect, it } from "vitest";
import { BAR_TEXT } from "../shared/bar-text";
import type { ReviewerStanding } from "../shared/decision-types";
import { IdempotencyKeys, executionSummary, expiryLabel, isExpired, isOpen, outcomeLabel, selfReviewNote, shortDigest, whyNotYou } from "./approvals";

const NOW = Date.parse("2026-10-05T12:00:00Z");
describe("approval helpers", () => {
  it("labels time to expiry and expired state", () => {
    expect(expiryLabel("2026-10-05T12:30:00Z", NOW)).toBe("Expires in 30m");
    expect(expiryLabel("2026-10-05T14:05:00Z", NOW)).toBe("Expires in 2h 5m");
    expect(expiryLabel("2026-10-05T12:00:20Z", NOW)).toBe("Expires in less than a minute");
    expect(expiryLabel("2026-10-05T11:45:00Z", NOW)).toBe("Expired 15m ago");
    expect(expiryLabel("2026-10-12T12:00:00Z", NOW)).toBe("Expires in 7d");
  });
  it("tells open, closed and expired requests apart", () => {
    expect(isExpired("2026-10-05T11:59:59Z", NOW)).toBe(true);
    expect([isOpen("pending"), isOpen("changes_requested"), isOpen("approved")]).toEqual([true, true, false]);
  });
  it("says why someone may not decide, from what the server answered", () => {
    const viewer = (standing: Partial<ReviewerStanding>): ReviewerStanding => ({ mayDecide: false, mayEdit: false, mayReject: true, barred: null, ...standing });
    expect(whyNotYou({ status: "pending", viewer: viewer({ mayDecide: true }) })).toBeNull();
    for (const barred of ["requester", "author", "starter", "sender"] as const) expect(whyNotYou({ status: "pending", viewer: viewer({ barred }) }, "Bob")).toBe(BAR_TEXT[barred]);
    expect(whyNotYou({ status: "pending", viewer: viewer({}) }, "Bob")).toBe("This approval is assigned to Bob.");
    expect(whyNotYou({ status: "pending", viewer: viewer({}) })).toBe("Someone else must decide it.");
    expect(whyNotYou({ status: "pending", viewer: viewer({ mayReject: false }) })).toBe("Someone else must decide it. You can read it.");
    expect(whyNotYou({ status: "changes_requested", viewer: viewer({ barred: "requester" }) })).toMatch(/^A reviewer asked for changes/);
    expect(whyNotYou({ status: "pending" }), "without an answer from the server nobody may decide").not.toBeNull();
  });
  it("does not send someone to other people when nobody is left who may approve, and says what helps", () => {
    const why = (status: "pending" | "changes_requested", standing: Partial<ReviewerStanding> = {}) => whyNotYou({ status, viewer: { mayDecide: false, mayEdit: false, mayReject: true, barred: null, nobodyLeft: true, ...standing } }, "Bob")!;
    const helps = "and start a new conversation, or have an administrator give somebody else access to the agent.";
    expect(why("pending", { barred: "sender" })).toBe(`You wrote in the conversation that led to this request, and nobody is left who may approve it. Reject it ${helps}`);
    expect(why("pending", { barred: "requester" })).toBe(`You opened this request, and nobody is left who may approve it. Withdraw it ${helps}`);
    expect(why("pending"), "assigned to someone who may not decide it any more").toBe(`Nobody is left who may approve it. Reject it ${helps}`);
    expect(why("pending", { mayReject: false }), "a reader").toBe("Nobody is left who may approve it. An administrator can give somebody else access to the agent.");
    expect(why("changes_requested", { mayReject: false })).toBe(`A reviewer asked for changes, and nobody is left who may approve a new version. Cancel the task ${helps}`);
    for (const status of ["pending", "changes_requested"] as const) expect(why(status)).not.toContain("someone else must");
  });
  it("names the assignment when only that stands in the way, and what then helps", () => {
    const why = (status: "pending" | "changes_requested", standing: Partial<ReviewerStanding> = {}, requesterUserId: string | null = "ada") => whyNotYou({ status, requesterUserId, viewer: { mayDecide: false, mayEdit: false, mayReject: true, barred: null, nobodyLeft: true, assignedTo: "Cy", ...standing } }, "Cy")!;
    expect(why("pending", { mayReject: false }), "a reader").toBe("This request is assigned to Cy, who can no longer decide it. Someone who can work with the agent can reject it, and let someone who had a part in the work request the approval again.");
    expect(why("pending", { barred: "starter", likely: true })).toBe("You may have started this work, and the request is assigned to Cy, who can no longer decide it. Reject it and request the approval again.");
    const sentBack = "A reviewer asked for changes, and the request is assigned to Cy, who can no longer decide it.";
    expect(why("changes_requested", { barred: "requester" })).toBe(`${sentBack} Withdraw it and request the approval again.`);
    expect(why("changes_requested", { mayReject: false })).toBe(`${sentBack} Whoever opened it can withdraw it and request the approval again.`);
    expect(why("changes_requested", { mayReject: false }, null), "the agent opened it, and nobody can withdraw that").toBe(`${sentBack} Cancel the task and start a new conversation.`);
    for (const status of ["pending", "changes_requested"] as const) expect(why(status), "access for somebody else does not help").not.toContain("give somebody else access");
  });
  it("does not say that someone started the work when nobody knows for certain", () => {
    const viewer: ReviewerStanding = { mayDecide: false, mayEdit: false, mayReject: true, barred: "starter", likely: true };
    expect(whyNotYou({ status: "pending", viewer })).toBe("You may have started this work, so someone else must decide it.");
    expect(whyNotYou({ status: "pending", viewer: { ...viewer, nobodyLeft: true } })).toMatch(/^You may have started this work, and nobody is left/);
  });
  it("words a decision by someone who had a part in the work", () => {
    expect(outcomeLabel({ outcome: "reject", reviewerUserId: "ada" }, { requesterUserId: "ada" })).toBe("Withdrawn");
    expect(outcomeLabel({ outcome: "reject", reviewerUserId: "bob" }, { requesterUserId: "ada" })).toBe("Rejected");
    expect(outcomeLabel({ outcome: "approve", reviewerUserId: "ada" }, { requesterUserId: "ada" })).toBe("Approved");
    expect(selfReviewNote({ outcome: "approve", selfReview: true })).toMatch(/this installation allows it/);
    expect(selfReviewNote({ outcome: "reject", selfReview: true }), "rejecting is always allowed").not.toMatch(/installation/);
    expect(selfReviewNote({ outcome: "approve", selfReview: false })).toBeNull();
  });
  it("summarizes delivery honestly, including the unknown outcome", () => {
    expect(executionSummary({ status: "pending", observedTaskState: null, error: null })).toBe("Queued to send to the agent");
    expect(executionSummary({ status: "succeeded", observedTaskState: "TASK_STATE_COMPLETED", error: null })).toBe("Delivered to the agent; task is now completed");
    expect(executionSummary({ status: "uncertain", observedTaskState: null, error: null })).toMatch(/not resent automatically/);
  });
  it("reuses a key for an identical retry and issues a new key for changed input", () => {
    let count = 0;
    const keys = new IdempotencyKeys(() => `key-${++count}`);
    expect(keys.keyFor("approve:1:")).toBe("key-1");
    expect(keys.keyFor("approve:1:")).toBe("key-1");
    expect(keys.keyFor("reject:1:too risky")).toBe("key-2");
    keys.clear();
    expect(keys.keyFor("approve:1:")).toBe("key-3");
  });
  it("shortens digests for display", () => expect(shortDigest("a".repeat(64))).toHaveLength(12));
});
