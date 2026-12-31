import { describe, expect, it } from "vitest";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { BAR_TEXT } from "@/shared/bar-text";
import type { DecisionRequestView, ReviewerStanding } from "@/shared/decision-types";
import type { DurableTaskView } from "@/shared/task-types";
import { attentionOf } from "./task-attention";

const task = (extra: Partial<DurableTaskView> = {}): DurableTaskView => ({ localId: "own", taskId: "remote", agentId: "a", agentName: "Deployer", tenant: "", contextId: "ctx", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", canOperate: true,
  createdAt: "", updatedAt: "", artifacts: [], referenceLinks: {}, messages: [{ id: "q", role: "agent", fromStatus: true, timestamp: "", parts: [{ id: "p", kind: "text", value: "Which region?", mediaType: "text/plain" }] }], ...extra });
const open = (taskId: string, viewer: ReviewerStanding): ConversationApprovals => ({ decisions: [{ id: "ap", taskId, title: "Delete it", status: "pending", viewer } as DecisionRequestView],
  block: { kind: "approval_open", hidden: 0, requests: [{ id: "ap", taskId, title: "Delete it", status: "pending", expiresAt: "" }] } });
const none: ConversationApprovals = { decisions: [], block: null };
const mine: ReviewerStanding = { mayDecide: true, mayReject: true, barred: null }, barred: ReviewerStanding = { mayDecide: false, mayReject: true, barred: "starter" };

describe("what a task waits for", () => {
  it("is an approval, for the person who may decide it and for the one who may not", () => {
    expect(attentionOf(task(), open("own", mine))).toMatchObject({ title: "Waiting for your approval", yours: true, action: { label: "Review approval", href: "/approvals/ap" } });
    expect(attentionOf(task(), open("own", barred))).toMatchObject({ title: "Waiting for an approval", text: `“Delete it”. ${BAR_TEXT.starter}`, yours: false, action: { label: "Open approval" } });
  });
  it("is an answer to the agent's question", () => {
    expect(attentionOf(task(), none)).toMatchObject({ title: "Waiting for your input", text: "Which region?", yours: true, action: { label: "Answer in chat" } });
    expect(attentionOf(task({ state: "TASK_STATE_AUTH_REQUIRED" }), none)).toMatchObject({ title: "Waiting for you to give the agent access", yours: true });
    expect(attentionOf(task({ canOperate: false }), none)).toMatchObject({ title: "Waiting for input", yours: false });
  });
  it("is someone else while the server would refuse an answer", () => {
    expect(attentionOf(task(), open("other", mine))).toMatchObject({ title: "Waiting for input", text: "Another approval in this conversation has to be decided first.", yours: false, action: { href: "/approvals/ap" } });
    expect(attentionOf(task(), { decisions: [], block: { ...open("own", barred).block!, kind: "approval_unanswered" } })).toMatchObject({ title: "Someone else must answer the agent", yours: false, action: { href: "/approvals/ap" } });
    expect(attentionOf(task(), { decisions: [], block: { kind: "approval_open", hidden: 1, requests: [] } })!.action).toBeUndefined();
  });
  it("is nothing for a task that runs or is finished, a direct reply, or before the server answered", () => {
    expect(attentionOf(task({ state: "TASK_STATE_WORKING" }), open("other", mine))).toBeNull();
    expect(attentionOf(task({ state: "TASK_STATE_COMPLETED" }), none)).toBeNull();
    expect(attentionOf(task({ kind: "message" }), none)).toBeNull();
    expect(attentionOf(task(), undefined)).toBeNull();
  });
});
