// @vitest-environment jsdom
import { act, Suspense, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ApprovalPage from "@/app/(home)/approvals/[decisionId]/page";
import { ChatApprovals } from "@/components/approvals/chat-approvals";
import { RequestApprovalDialog } from "@/components/approvals/request-approval-dialog";
import { TaskApprovals } from "@/components/approvals/task-approvals";
import { ApprovalsSection } from "@/components/agents/approvals-section";
import { ComposerLocked } from "@/components/chat/composer-lock";
import { composerState, type ComposerFacts } from "@/components/chat/composer-state";
import { BubblePart } from "@/components/chat/part-content";
import { StructuredForm } from "@/components/chat/structured-form";
import { attentionOf, TaskAttention } from "@/components/tasks/task-attention";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "@/lib/chat-activity";
import { useAgentStore } from "@/store/agent-store";
import { STRUCTURED_FORM_EXTENSION_URI, STRUCTURED_FORM_MEDIA_TYPE, parseFormDefinition } from "@/shared/structured-form";
import type { AgentApprovalsView } from "@/shared/agent-approvals";
import type { ToldView } from "@/shared/channel-types";
import type { DecisionDetail, ProposedAction } from "@/shared/decision-types";
import type { NormalizedPart } from "@/shared/parts";
import type { DurableTaskView } from "@/shared/task-types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), usePathname: () => "/approvals/ap" }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement, root: Root, approval: DecisionDetail;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  useAgentStore.setState({ agents: [], status: "ready" });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  const reviewers = [{ membershipId: "m-ada", displayName: he("me"), role: "operator", self: true, barred: null }, { membershipId: "m-cy", displayName: he("cy"), role: "operator", self: false, barred: null }];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.startsWith("/api/reviewers") ? { reviewers } : url.endsWith("/told") ? told : url.endsWith("/approval-audience") ? audience : url.startsWith("/api/tasks/") ? { task } : url === "/api/agents" ? { agents: [{ id: "a", card: { capabilities: { extensions: [{ uri: STRUCTURED_FORM_EXTENSION_URI }] } } }] } : approval)));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

/** A Hebrew sentence that says the opposite when it takes the direction of an English page. The word says where it stands. */
const he = (where: string) => `[\u05DC\u05D3\u05E0\u05D9] \u05DC\u05E9\u05DC\u05DD [\u05DC\u05D9\u05D5\u05E1\u05D9] \u05DC\u05D0 (${where})`;
/** The places where such a sentence would do that: neither its element nor the characters around it give it a direction of its own. */
function strays() {
  const found: string[] = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (/[\u0590-\u05FF]/.test(node.textContent!.replace(/\u2068[^\u2069]*\u2069/g, "")) && !node.parentElement!.closest("[dir=auto], bdi, bdo")) found.push(node.textContent!);
  for (const field of document.querySelectorAll<HTMLInputElement>("input, textarea")) if (/[\u0590-\u05FF]/.test(field.value) && field.dir !== "auto") found.push(field.value);
  return found;
}
/** The texts of the agent and of whoever proposes, which marks that pile up could carry over what stands around them: nothing holds them in a box of their own. In the note such marks are named. */
function loose() {
  const found: string[] = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (/[\u0590-\u05FF]/.test(node.textContent!) && !/\((bob|cy|me)\)/.test(node.textContent!) && !node.parentElement!.closest(".own-box, .truncate, select, textarea, bdo")) found.push(node.textContent!);
  return found;
}
const shows = (...places: string[]) => { const all = [document.body.textContent!, ...[...document.querySelectorAll<HTMLInputElement>("input, textarea")].map((field) => field.value)].join("\n"); return places.filter((place) => !all.includes(he(place))); };
const render = (children: ReactNode) => act(async () => root.render(<Suspense>{children}</Suspense>));
const press = (label: string) => act(async () => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label)!.click());

const form = { title: he("form"), description: he("about the form"), submitLabel: he("submit"), schema: { type: "object", properties: { scope: { type: "string", title: he("field"), description: he("about the field"), enum: [he("value")], enumNames: [he("name")] }, note: { type: "string", title: he("note") }, sure: { type: "boolean", title: he("box") } } } };
const data = (value: unknown, mediaType: string) => ({ id: mediaType, kind: "data", value, mediaType }) as NormalizedPart;
const asked = (...parts: unknown[]) => ({ id: "q", role: "agent", fromStatus: true, timestamp: "", parts });
const task = { localId: "t", taskId: "remote", agentId: "a", agentName: "Agent", tenant: "", contextId: "ctx", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", canOperate: true, createdAt: "", updatedAt: "", artifacts: [], referenceLinks: {}, promptId: "q", messages: [asked(data(form, STRUCTURED_FORM_MEDIA_TYPE))] } as unknown as DurableTaskView;
const later = new Date(Date.now() + 3_600_000).toISOString(), may = { mayDecide: true, mayEdit: true, mayReject: true, barred: null };
const detail = (action: ProposedAction): DecisionDetail => ({
  request: { id: "ap", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: action.kind, status: "pending", title: he("title"), summary: he("summary"), risk: "high", policy: { allowedOutcomes: ["approve", "reject", "edit", "request_changes", "delegate"], separationOfDuties: true },
    requesterUserId: "bob", assignedMembershipId: "m-cy", currentRevision: 2, expiresAt: later, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", agentName: he("agent"), taskTitle: he("task"), viewer: may },
  revisions: [1, 2].map((number) => ({ id: `r${number}`, number, action: number === 1 && action.kind === "send_message" ? { ...action, text: he("earlier") } : action, digest: "d".repeat(64), authorType: "user", authorUserId: "bob", createdAt: "2026-01-01T00:00:00Z" })),
  decisions: [{ id: "d", requestId: "ap", revisionId: "r1", revisionDigest: "d".repeat(64), outcome: "delegate", rationale: he("reason"), reviewerUserId: "bob", reviewerMembershipId: "m-bob", delegateMembershipId: "m-cy", createdAt: "2026-01-01T00:00:00Z", selfReview: false }],
  executions: [], people: { bob: he("bob"), "m-cy": he("cy") }, viewer: { userId: "ada", membershipId: "m-ada", role: "admin", ...may }, origin: { startedByUserId: "bob", outside: false }, question: { mark: "m", waiting: true, text: he("question"), form: he("asked form"), other: true } });

const told: ToldView = { sent: [{ name: he("told"), channel: "slack", version: 2, state: "sent", sentAt: later, dueAt: null, errorCode: null }, { name: he("earlier told"), channel: "email", version: 1, state: "waiting", sentAt: null, dueAt: null, errorCode: null }], everyoneElseAt: later };
const audience: AgentApprovalsView = { kinds: ["slack"], shareAction: "never", skillOnly: false, why: "everyone", total: 4, outside: 0, others: 0, people: [1, 2, 3, 4].map((number) => ({ name: he(`reviewer ${number}`), channels: [] })),
  choice: { team: { id: "t", name: he("team"), enabled: false }, teams: [{ id: "u", name: he("other team") }] } };

describe("a text of an agent or a person never takes its direction from the page, and stays in its own box", () => {
  it.each(["send_message", "send_data"] as const)("where somebody decides about a %s: on the page, in the editor and in the confirmation", async (kind) => {
    approval = detail(kind === "send_message" ? { kind, text: he("text"), data: { note: he("data") } } : { kind, form, values: { scope: he("value"), note: he("words") } });
    const params = Promise.resolve({ decisionId: "ap" }); await act(async () => { await params; });
    await render(<ApprovalPage params={params} />);
    const action = kind === "send_message" ? ["text", "data"] : ["form", "field", "name", "value", "note", "words", "box"];
    expect(shows("title", "summary", "question", "asked form", "agent", "bob", "cy", "reason", "told", "earlier told", ...(kind === "send_message" ? ["earlier"] : []), ...action)).toEqual([]);
    expect(strays()).toEqual([]); expect(loose()).toEqual([]);
    await press("Edit…");
    expect(shows(...(kind === "send_message" ? ["text"] : ["about the field", "words"]))).toEqual([]); expect(strays()).toEqual([]); expect(loose()).toEqual([]);
    await press("Cancel edit"); await press("Delegate…");
    expect(strays()).toEqual([]);
    await press("Cancel"); await press("Approve…");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain(he("title")); expect(strays()).toEqual([]); expect(loose()).toEqual([]);
  });

  it("where an administrator chooses who is told first", async () => {
    await render(<ApprovalsSection agentId="a" />);
    expect(shows("team", "other team", "reviewer 1", "reviewer 2", "reviewer 3", "reviewer 4")).toEqual([]);
    expect(strays()).toEqual([]); expect(loose()).toEqual([]);
  });

  it("in the dialog that asks for an approval", async () => {
    await render(<RequestApprovalDialog taskId="t" open onOpenChange={() => undefined} />);
    for (const id of ["ra-title", "ra-summary", "ra-text"]) expect(document.querySelector<HTMLElement>(`#${id}`)!.dir, id).toBe("auto");
    await act(async () => { const kind = document.querySelector<HTMLSelectElement>("#ra-kind")!; kind.value = "form"; kind.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(shows("form", "field", "name", "cy")).toEqual([]); expect(strays()).toEqual([]);
  });

  it("in the chat and on the task", async () => {
    const { request } = detail({ kind: "send_message", text: "Yes" }), barred = { ...request, viewer: { ...may, mayDecide: false, barred: "starter" as const } };
    const approvals = (kind: "approval_open" | "approval_unanswered", status: "pending" | "rejected") => ({ decisions: kind === "approval_open" ? [barred] : [], block: { kind, hidden: 0, requests: [{ id: "ap", taskId: "t", title: he("title"), status, expiresAt: later }] } });
    const facts: ComposerFacts = { agent: "ready", canOperate: true, approvals: undefined, last: null, target: task, extensions: [], a2ui: false };
    const locks = [approvals("approval_open", "pending"), approvals("approval_unanswered", "rejected")].map((found) => composerState({ ...facts, approvals: found }));
    const notice = composerState({ ...facts, approvals: { decisions: [], block: null }, last: { id: "ap", title: he("title"), status: "approved", delivery: "failed" } });
    const waits = attentionOf(task, approvals("approval_open", "pending"), null)!, question = attentionOf({ ...task, messages: [asked({ id: "p", kind: "text", mediaType: "text/plain", value: he("question") })] } as unknown as DurableTaskView, { decisions: [], block: null }, null)!;
    await render(<>
      <ChatApprovals requests={[request]} onDecided={() => undefined} />
      <TaskApprovals taskId="t" requests={[request]} canRequest={false} onChanged={() => undefined} />
      <StructuredForm form={parseFormDefinition(form)!} onSubmit={() => undefined} />
      <BubblePart part={data(form, STRUCTURED_FORM_MEDIA_TYPE)} />
      <BubblePart part={data({ title: he("asks"), risk: he("risk"), action: {} }, APPROVAL_REQUEST_MEDIA_TYPE)} />
      <BubblePart part={data({ scope: he("value") }, "application/json")} onUser form={parseFormDefinition(form)!} />
      <BubblePart part={{ id: "x", kind: "text", mediaType: "text/plain", value: he("bubble") } as NormalizedPart} />
      {locks.map((state, index) => state.mode === "locked" && <ComposerLocked key={index} lock={state.lock} replaces={{ current: null }} onPropose={() => undefined} onCancelTask={() => undefined} />)}
      <p>{notice.mode === "open" && notice.notice!.text}</p>
      <TaskAttention attention={waits} /><TaskAttention attention={question} />
    </>);
    expect(locks.map((state) => state.mode)).toEqual(["locked", "locked"]);
    expect(shows("title", "summary", "about the form", "submit", "asks", "risk", "bubble", "question")).toEqual([]);
    // What the agent sent, word for word and folded away, is shown by the viewer for data.
    for (const sent of document.querySelectorAll("details")) sent.remove();
    expect(strays()).toEqual([]);
  });
});
