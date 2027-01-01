import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LastApproval } from "@/components/approvals/use-last-approval";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "@/lib/chat-activity";
import { BAR_TEXT } from "@/shared/bar-text";
import type { DecisionRequestView, ExecutionStatus, ReviewerStanding } from "@/shared/decision-types";
import type { DurableTaskView } from "@/shared/task-types";
import { attentionOf, TaskAttention } from "./task-attention";

const task = (extra: Partial<DurableTaskView> = {}): DurableTaskView => ({ localId: "own", taskId: "remote", agentId: "a", agentName: "Deployer", tenant: "", contextId: "ctx", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", canOperate: true,
  createdAt: "", updatedAt: "", artifacts: [], referenceLinks: {}, messages: [{ id: "q", role: "agent", fromStatus: true, timestamp: "", parts: [{ id: "p", kind: "text", value: "Which region?", mediaType: "text/plain" }] }], ...extra });
const open = (taskId: string, viewer: ReviewerStanding): ConversationApprovals => ({ decisions: [{ id: "ap", taskId, title: "Delete it", status: "pending", viewer } as DecisionRequestView],
  block: { kind: "approval_open", hidden: 0, requests: [{ id: "ap", taskId, title: "Delete it", status: "pending", expiresAt: "" }] } });
const none: ConversationApprovals = { decisions: [], block: null };
const given = (delivery: ExecutionStatus): LastApproval => ({ id: "ap", title: "Delete it", status: "approved", delivery });
const mine: ReviewerStanding = { mayDecide: true, mayEdit: true, mayReject: true, barred: null }, barred: ReviewerStanding = { mayDecide: false, mayEdit: false, mayReject: true, barred: "starter" };

describe("what a task waits for", () => {
  it("is an approval, for the person who may decide it and for the one who may not", () => {
    expect(attentionOf(task(), open("own", mine), null)).toMatchObject({ title: "Waiting for your approval", yours: true, action: { label: "Review approval", href: "/approvals/ap" } });
    expect(attentionOf(task(), open("own", barred), null)).toMatchObject({ title: "Waiting for an approval", text: `“Delete it”. ${BAR_TEXT.starter}`, yours: false, action: { label: "Open approval" } });
  });
  it("is an answer to the agent's question", () => {
    expect(attentionOf(task(), none, null)).toMatchObject({ title: "Waiting for your input", text: "Which region?", yours: true, action: { label: "Answer in chat" } });
    expect(attentionOf(task({ state: "TASK_STATE_AUTH_REQUIRED" }), none, null)).toMatchObject({ title: "Waiting for you to give the agent access", yours: true });
    expect(attentionOf(task({ canOperate: false }), none, null)).toMatchObject({ title: "Waiting for input", yours: false });
  });
  it("is someone else while the server would refuse an answer", () => {
    expect(attentionOf(task(), open("other", mine), null)).toMatchObject({ title: "Waiting for input", text: "Another approval in this conversation has to be decided first.", yours: false, action: { href: "/approvals/ap" } });
    expect(attentionOf(task(), { decisions: [], block: { kind: "approval_unknown", requests: [], hidden: 0 } }, null)).toMatchObject({ title: "Waiting for input", yours: false, text: expect.stringContaining("was lost") });
    expect(attentionOf(task(), { decisions: [], block: { ...open("own", barred).block!, kind: "approval_unanswered" } }, null)).toMatchObject({ title: "Someone else must answer the agent", yours: false, action: { href: "/approvals/ap" } });
    expect(attentionOf(task(), { decisions: [], block: { kind: "approval_open", hidden: 1, requests: [] } }, null)!.action).toBeUndefined();
  });
  it("says after a lost answer whether the task is read again, and what helps if not", () => {
    const text = (readAgain: boolean) => attentionOf(task(), { decisions: [], block: { kind: "approval_unknown", requests: [], hidden: 0, readAgain } }, null)!.text;
    expect(text(true)).toContain("Taskbay reads the task again in a moment.");
    expect(text(false)).toContain("Ask someone else who can work with the agent to answer, or start a new conversation.");
    expect(text(false)).not.toContain("reads the task again");
  });
  it("is nobody while an approved answer is on its way, and someone again when it did not arrive", () => {
    const unanswered: ConversationApprovals = { decisions: [], block: { kind: "approval_unanswered", hidden: 0, requests: [{ id: "ap", taskId: "own", title: "Delete it", status: "approved", expiresAt: "" }] } };
    for (const status of ["pending", "dispatching"] as const) {
      for (const [who, approvals, canOperate] of [["the reviewer", none, true], ["the starter", unanswered, true], ["a reader", none, false]] as const)
        expect(attentionOf(task({ canOperate }), approvals, given(status)), `${who}, ${status}`)
          .toEqual({ title: "Approved", text: "The approved answer is on its way to the agent.", yours: false, action: { label: "Open approval", href: "/approvals/ap" } });
    }
    expect(attentionOf(task(), unanswered, given("failed"))).toMatchObject({ propose: true, text: "You had a part in this work, and the approved answer did not reach the agent. You can propose a reply that someone else approves." });
    expect(attentionOf(task(), unanswered, given("uncertain"))).toMatchObject({ propose: true, text: expect.stringContaining("Taskbay can't tell whether the approved answer reached the agent") });
    const other = attentionOf(task(), unanswered, { id: "newer", title: "Say it differently", status: "rejected" })!;
    expect(other.text, "how the delivery ended is not known here: it may have failed for certain").toContain("the approved answer is not known to have reached the agent");
    expect(other.text).not.toContain("can't tell");
    expect(attentionOf(task(), none, given("succeeded")), "the agent asked something new").toMatchObject({ title: "Waiting for your input", text: "Which region?" });
    expect(attentionOf(task(), open("own", mine), given("pending")), "an open approval comes first").toMatchObject({ title: "Waiting for your approval" });
  });
  it("is nobody who could answer when everyone had a part in the work, and says what helps", () => {
    for (const status of ["rejected", "changes_requested"] as const) {
      const stuck: ConversationApprovals = { decisions: [], block: { kind: "approval_unanswered", hidden: 0, requests: [{ id: "ap", taskId: "own", title: "Delete it", status, expiresAt: "", nobodyLeft: true }] } };
      expect(attentionOf(task(), stuck, null), status).toMatchObject({ title: "Nobody is left who may answer the agent", yours: false, propose: false,
        text: "You had a part in this work, and the agent did not get the approval it asked for. Cancel the task and start a new conversation, or have an administrator give somebody else access to the agent." });
    }
    expect(attentionOf(task(), open("own", { ...barred, nobodyLeft: true }), null)!.text).toContain("nobody is left who may approve it");
  });
  it("is an answer after the approval was not given, and says why", () => {
    const asked = task({ messages: [{ id: "q", role: "agent", fromStatus: true, timestamp: "", parts: [{ id: "p", kind: "text", value: "A person must approve this.", mediaType: "text/plain" }, { id: "d", kind: "data", value: {}, mediaType: APPROVAL_REQUEST_MEDIA_TYPE }] }] });
    expect(attentionOf(asked, none, { id: "ap", title: "Delete it", status: "rejected" })).toEqual({ title: "Waiting for your input", text: "“Delete it”: The approval was rejected. The agent still waits for an answer.", yours: true,
      action: { label: "Answer in chat", href: expect.stringMatching(/^\/chat\/c-/) }, background: { label: "Open approval", href: "/approvals/ap" } });
    expect(attentionOf(asked, none, given("uncertain"))!.text, "the agent may have gone on").toBe("“Delete it”: Taskbay can't tell whether the approved answer arrived. Look at what the agent did before you answer.");
    expect(attentionOf(asked, { decisions: [], block: { kind: "approval_unanswered", hidden: 0, requests: [{ id: "ap", taskId: "own", title: "Delete it", status: "changes_requested", expiresAt: "" }] } }, { id: "ap", title: "Delete it", status: "changes_requested" }))
      .toMatchObject({ title: "Someone else must answer the agent", propose: false });
  });
  it("shortens a long question of the agent, but never what helps", () => {
    const html = (yours: boolean) => renderToStaticMarkup(<TaskAttention attention={{ title: "", text: "Long", yours }} />);
    expect([html(true), html(false)].map((shown) => shown.includes("line-clamp"))).toEqual([true, false]);
  });
  it("is nothing for a task that runs or is finished, a direct reply, or before the server answered", () => {
    expect(attentionOf(task({ state: "TASK_STATE_WORKING" }), open("other", mine), null)).toBeNull();
    expect(attentionOf(task({ state: "TASK_STATE_COMPLETED" }), none, null)).toBeNull();
    expect(attentionOf(task({ kind: "message" }), none, null)).toBeNull();
    expect(attentionOf(task(), undefined, null)).toBeNull();
    expect(attentionOf(task(), none, undefined)).toBeNull();
  });
});
