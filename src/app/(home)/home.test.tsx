// @vitest-environment jsdom
import { act, Suspense, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/components/session-context";
import { BAR_TEXT, OTHER_FORM_TEXT } from "@/shared/bar-text";
import type { AgentQuestion, DecisionDetail, ReviewerOption, ReviewerStanding } from "@/shared/decision-types";
import type { ToldView } from "@/shared/channel-types";
import type { InboxBlock, InboxItem } from "@/shared/inbox-types";
import { useAgentStore } from "@/store/agent-store";
import ApprovalPage from "./approvals/[decisionId]/page";
import HomeOverview from "./inbox/page";
import HomeLayout from "./layout";

let params: Record<string, string> = {}, search = "";
vi.mock("next/navigation", () => ({ usePathname: () => (params.decisionId ? `/approvals/${params.decisionId}` : "/inbox"), useParams: () => params, useSearchParams: () => new URLSearchParams(search), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href, className, onClick, ref, "aria-current": current }: ComponentProps<"a"> & { href: string }) => <a ref={ref} href={href} className={className} onClick={onClick} aria-current={current}>{children}</a> }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const later = new Date(Date.now() + 3_600_000).toISOString();
const item = (extra: Partial<InboxItem>): InboxItem => ({ kind: "approval", id: "ap", taskId: "t", agentId: "a", agentName: "Deployer", skillId: null, status: "pending", open: true, needsYou: true, title: "Delete staging", risk: "high",
  assigneeMembershipId: null, assigneeName: null, dueAt: null, expiresAt: later, escalationLevel: 0, updatedAt: "2026-01-01T00:00:00Z", ...extra });
const standing = (extra: Partial<ReviewerStanding> = {}): ReviewerStanding => ({ mayDecide: false, mayEdit: extra.mayDecide ?? false, mayReject: true, barred: null, ...extra });
const detail = (viewer: ReviewerStanding, extra: { request?: Partial<DecisionDetail["request"]>; rest?: Partial<DecisionDetail> } = {}): DecisionDetail => ({
  request: { id: "ap", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: "pending", title: "Delete staging", summary: "", risk: "high", policy: { allowedOutcomes: ["approve", "reject", "edit", "request_changes", "delegate"], separationOfDuties: true },
    requesterUserId: null, assignedMembershipId: null, currentRevision: 1, expiresAt: later, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", agentName: "Deployer", ...extra.request },
  revisions: [{ id: "r1", number: 1, action: { kind: "send_message", text: "Yes, delete it" }, digest: "d".repeat(64), authorType: "agent", authorUserId: null, createdAt: "2026-01-01T00:00:00Z" }],
  decisions: [], executions: [], people: { bob: "Bob", "m-bob": "Bob" }, viewer: { userId: "ada", membershipId: "m-ada", role: "operator", ...viewer }, origin: { startedByUserId: "bob", outside: false }, ...extra.rest });

let container: HTMLDivElement, root: Root, inbox: InboxItem[], approval: DecisionDetail, told: ToldView | null, reviewers: ReviewerOption[], reads: string[], posts: Array<{ url: string; body: Record<string, unknown>; key: string | null }>, answer: () => Response;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  useAgentStore.setState({ agents: [{ id: "a", cardUrl: "https://agent.test/card.json", source: "managed", canOperate: true }], status: "ready" });
  params = {}; search = ""; inbox = []; told = null; reviewers = [{ membershipId: "m-ada", displayName: "Ada", role: "operator", self: true, barred: null }]; reads = []; posts = []; answer = () => Response.json({});
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push({ url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("Idempotency-Key") }); return answer(); }
    reads.push(url);
    if (url.startsWith("/api/inbox")) return Response.json({ items: inbox, next: null });
    if (url.startsWith("/api/reviewers")) return Response.json({ reviewers });
    if (url.endsWith("/told")) return Response.json(told);
    return Response.json(approval);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const render = (children: ReactNode) => act(async () => root.render(<SessionProvider session={{ userId: "ada", displayName: "Ada", role: "operator", development: false }}><Suspense>{children}</Suspense></SessionProvider>));
const button = (label: string) => [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
const press = (label: string) => act(async () => button(label)!.click());
const type = (field: string, value: string) => act(async () => {
  const input = container.querySelector<HTMLTextAreaElement>(field)!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("the Home list", () => {
  const open = () => container.querySelector('[aria-current="true"]')?.getAttribute("href");
  it("stays beside a task and an approval that are opened from it, and marks the open one", async () => {
    inbox = [item({}), item({ kind: "task", id: "t2", status: "TASK_STATE_INPUT_REQUIRED", title: "Pick a region", risk: null })];
    search = "kind=approval&view=all";
    await render(<HomeLayout>overview</HomeLayout>);
    expect(reads).toEqual(["/api/inbox?view=all&limit=30&kind=approval"]);
    expect([...container.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["/approvals/ap", "/inbox/tasks/t2"]);
    search = "";
    for (const [opened, href] of [[{ decisionId: "ap" }, "/approvals/ap"], [{ taskId: "t2" }, "/inbox/tasks/t2"]] as const) {
      params = opened;
      await render(<HomeLayout>detail</HomeLayout>);
      expect(open()).toBe(href);
    }
    expect(reads, "the filters stay, so nothing is read again").toHaveLength(1);
  });
  it("keeps the filters a person chose when Back leads to the link they came through", async () => {
    search = "kind=approval&view=needs-input";
    await render(<HomeLayout>overview</HomeLayout>);
    const show = container.querySelector("select")!;
    expect(show.value).toBe("approval");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(show, "");
      show.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const link = search;
    search = ""; params = { decisionId: "ap" };
    await render(<HomeLayout>detail</HomeLayout>);
    search = link; params = {};
    await render(<HomeLayout>overview</HomeLayout>);
    expect(show.value).toBe("");
    search = "kind=task";
    await render(<HomeLayout>overview</HomeLayout>);
    expect(show.value, "another link sets them again").toBe("task");
  });
  it("brings the row of an item that was opened from a link into view", async () => {
    const scrolled: Array<string | null> = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this.getAttribute("href")); };
    inbox = [item({}), item({ id: "ap2" })]; params = { decisionId: "ap2" };
    await render(<HomeLayout>detail</HomeLayout>);
    expect(scrolled).toEqual(["/approvals/ap2"]);
  });
  it("lets the keyboard follow into the item it opens and come back, and leaves the pointer alone", async () => {
    inbox = [item({}), item({ id: "ap2" })];
    await render(<HomeLayout>overview</HomeLayout>);
    const row = (id: string) => container.querySelector<HTMLElement>(`a[href="/approvals/${id}"]`)!, detail = container.querySelector("section[aria-label=Detail]");
    const open = async (id: string, pointer: number) => { row(id).focus(); row(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: pointer })); params = { decisionId: id }; await render(<HomeLayout>detail</HomeLayout>); };
    await open("ap", 1);
    expect(document.activeElement).toBe(row("ap"));
    await open("ap2", 0);
    expect(document.activeElement).toBe(detail);
    await press("Back to the list");
    expect(document.activeElement).toBe(row("ap2"));
  });
  it("says why an item waits for someone else", async () => {
    const notes = { barred: "Someone else must decide", assigned: "Someone else must decide", read_only: "You can only read this", approval_open: "An approval must be decided first", approval_unanswered: "Someone else must answer", approval_unknown: "The agent's last answer was lost" };
    inbox = [item({ id: "ap2" }), ...Object.keys(notes).map((blocked) => item({ id: blocked, needsYou: false, blocked: blocked as InboxBlock }))];
    await render(<HomeLayout>overview</HomeLayout>);
    const texts = [...container.querySelectorAll("a")].map((link) => link.textContent!);
    expect(texts.map((text) => Object.values(notes).find((note) => text.includes(note)))).toEqual([undefined, ...Object.values(notes)]);
    inbox = [item({ barred: "starter", status: "changes_requested" })];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.querySelector("a")!.textContent, "whoever started the work may write it").toContain("Needs a new version");
    expect(container.querySelector("a")!.textContent).not.toContain("Someone else must decide");
  });
  it("says what helps after a lost answer when nothing is read again", async () => {
    inbox = [true, false].map((readAgain) => item({ id: String(readAgain), kind: "task", needsYou: false, blocked: "approval_unknown", readAgain }));
    await render(<HomeLayout>overview</HomeLayout>);
    expect([...container.querySelectorAll("a")].map((link) => link.textContent!.includes("Ask someone else to reply"))).toEqual([false, true]);
  });
  it("does not count an item that waits for someone else as needing you", async () => {
    inbox = [item({ needsYou: false, blocked: "barred", barred: "starter" })];
    await render(<HomeOverview />);
    expect(container.textContent).toContain("You're all caught up");
    expect(container.textContent).toContain("waits for someone else");
    inbox = [item({ needsYou: false, blocked: "read_only" }), item({ id: "ap2" })];
    await act(async () => root.unmount()); root = createRoot(container);
    await render(<HomeOverview />);
    expect(container.textContent).toContain("1 item needs you");
  });
});

it("does not tell someone to connect a first agent when the agents could not be loaded", async () => {
  useAgentStore.setState({ agents: [], status: "error", error: "The server did not answer." });
  await render(<HomeOverview />);
  expect(container.textContent).not.toContain("Get started");
  expect(container.textContent).toContain("The server did not answer.");
});

it("does not say that nothing waits when the server could not tell", async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({ error: { message: "Something went wrong on the server. Try again." } }, { status: 500 }));
  await render(<HomeOverview />);
  expect(container.textContent).not.toContain("caught up");
  expect(container.textContent).toContain("What needs you could not be loaded");
});

describe("the approval page", () => {
  it("tells an approval that is not there from a server that fails", async () => {
    const answers = async (status: number, message: string) => {
      vi.mocked(fetch).mockImplementation(async () => Response.json({ error: { message } }, { status }));
      const id = Promise.resolve({ decisionId: "ap" }); await act(async () => { await id; }); await render(<ApprovalPage params={id} />);
      const heading = container.querySelector("h1")!.textContent;
      await act(async () => root.unmount()); root = createRoot(container);
      return heading;
    };
    expect(await answers(404, "Approval request not found.")).toBe("Approval not found");
    expect(await answers(500, "Something went wrong on the server. Try again.")).toBe("The approval could not be loaded");
  });
  const show = async (next: DecisionDetail) => { approval = next; const id = Promise.resolve({ decisionId: "ap" }); await act(async () => { await id; }); await render(<ApprovalPage params={id} />); };
  it("offers every outcome to someone who may decide, and sends what the confirmation showed", async () => {
    await show(detail(standing({ mayDecide: true })));
    for (const label of ["Approve…", "Edit…", "Request changes", "Delegate…", "Reject"]) expect(button(label), label).toBeDefined();
    expect(container.querySelector("[data-testid=origin]")!.textContent).toContain("Bob started this task.");
    await press("Approve…");
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Yes, delete it");
    expect(posts).toHaveLength(0);
    await press("Approve and send");
    expect(posts).toMatchObject([{ url: "/api/decisions/ap/decisions", body: { outcome: "approve", expectedRevision: 1, rationale: "" } }]);
    expect(document.activeElement!.textContent, "the focus is on the outcome, not lost with the button").toContain("High risk");
  });
  it("keeps the key of a decision without a clear answer, so trying again cannot decide twice", async () => {
    await show(detail(standing({ mayDecide: true })));
    await type("#rationale", "Too risky");
    answer = () => { throw new TypeError("Failed to fetch"); };
    await press("Reject");
    answer = () => Response.json({ error: { message: "Down." } }, { status: 503 });
    await press("Reject");
    answer = () => Response.json({ error: { message: "The request changed; reload it." } }, { status: 409 });
    await press("Reject");
    expect(container.querySelector("[role=alert]")!.textContent).toContain("The request changed; reload it.");
    await press("Reject");
    const keys = posts.map((post) => post.key);
    expect(new Set(keys.slice(0, 3)).size).toBe(1);
    expect(keys[3], "a clear refusal ends it").not.toBe(keys[0]);
  });
  it("asks whoever sends it back for a reason before anything is sent, and nobody who rejects it", async () => {
    await show(detail(standing({ mayDecide: true })));
    expect(container.querySelector("label[for=rationale]")!.textContent).toBe("Rationale (optional for Approve and Reject)");
    await press("Request changes");
    expect(posts).toHaveLength(0);
    expect(document.activeElement?.id).toBe("rationale");
    expect(container.textContent).toContain("Say why first.");
    await press("Delegate…");
    expect(container.querySelector("label[for=rationale]")!.textContent).toBe("Rationale (required)");
    await press("Cancel");
    await press("Reject");
    expect(posts).toMatchObject([{ body: { outcome: "reject", rationale: "" } }]);
    await act(async () => root.unmount()); root = createRoot(container);
    await show(detail(standing({ barred: "starter" })));
    expect(container.querySelector("label[for=rationale]")!.textContent).toBe("Rationale (optional)");
    await press("Reject");
    expect(posts.at(-1)!.body).toMatchObject({ outcome: "reject", rationale: "" });
  });
  it("says in the record in which chat somebody decided, and that a rejection had no reason", async () => {
    const made = (id: string, extra: object) => ({ id, requestId: "ap", revisionId: "r1", revisionDigest: "d".repeat(64), outcome: "approve" as const, rationale: "", reviewerUserId: "bob", reviewerMembershipId: "m-bob", delegateMembershipId: null, createdAt: "2026-01-01T00:00:00Z", selfReview: false, ...extra });
    await show(detail(standing({ mayReject: false }), { request: { status: "rejected" }, rest: { decisions: [made("1", { via: { surface: "slack", account: "U0BOB" } }), made("2", { outcome: "reject", via: { surface: "teams", account: "U0BOB" } }), made("3", { outcome: "reject", rationale: "Too risky" }), made("4", {})] } }));
    const record = [...container.querySelectorAll("section")].find((card) => card.textContent!.startsWith("Decision record"))!, revision = ` · revision 1 (${"d".repeat(12)})`;
    expect([...record.querySelectorAll("p")].map((line) => line.textContent)).toEqual([`by Bob in Slack${revision}`, `by Bob in Teams${revision}`, "No reason given.", `by Bob${revision}`, "Too risky", `by Bob${revision}`]);
    expect(container.textContent, "the account is in the audit trail").not.toContain("U0BOB");
  });
  describe("who was told", () => {
    const row = (name: string, extra: Partial<ToldView["sent"][number]> = {}) => ({ name, channel: "slack" as const, version: 1, state: "waiting" as const, sentAt: null, dueAt: null, errorCode: null, ...extra });
    const card = () => [...container.querySelectorAll("section")].find((section) => section.textContent!.startsWith("Who was told"));
    it("lists people with the channel, and older revisions apart", async () => {
      told = { sent: [row("Ada"), row("Bob", { version: 2, state: "not_sent", errorCode: "person_gone" }), row("Cy", { channel: "email", version: null, state: "not_needed" })], everyoneElseAt: later };
      const second = detail(standing(), { request: { currentRevision: 2 } }); second.revisions.push({ ...second.revisions[0], id: "r2", number: 2 });
      await show(second);
      expect([...card()!.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["Bob, Slack, not sent: Slack cannot reach this account.", "Cy, email, not needed any more", "Ada, Slack, waiting · revision 1"]);
      expect(card()!.querySelector("details")!.textContent).toBe("Earlier revisionsAda, Slack, waiting · revision 1");
      expect(card()!.textContent).toMatch(/Everyone else after \d/);
    });
    it("says when everybody was told in Taskbay, and nothing where no channel reaches people", async () => {
      told = { sent: [], everyoneElseAt: null };
      await show(detail(standing()));
      expect(card()!.textContent).toBe("Who was toldTold in Taskbay only.");
      await act(async () => root.unmount()); root = createRoot(container); told = null;
      await show(detail(standing()));
      expect(reads.filter((url) => url.endsWith("/told"))).toHaveLength(2);
      expect(card()).toBeUndefined();
    });
    it("is not asked for by somebody who may only read", async () => {
      useAgentStore.setState({ agents: [{ id: "a", cardUrl: "https://agent.test/card.json", source: "managed", canOperate: false }] });
      told = { sent: [row("Ada")], everyoneElseAt: null };
      await show(detail(standing({ mayReject: false })));
      expect([card(), reads.some((url) => url.endsWith("/told"))]).toEqual([undefined, false]);
      await act(async () => root.unmount()); root = createRoot(container);
      await show(detail(standing()));
      expect(card(), "somebody who may operate one skill").toBeDefined();
    });
  });
  it("tells a barred person why, and lets them only reject", async () => {
    for (const barred of ["starter", "sender", "author"] as const) {
      await show(detail(standing({ barred })));
      expect(container.querySelector("[data-testid=blocked-reason]")!.textContent).toBe(BAR_TEXT[barred]);
      for (const label of ["Approve…", "Edit…", "Request changes", "Delegate…", "Withdraw"]) expect(button(label), label).toBeUndefined();
      expect(button("Reject")).toBeDefined();
      await act(async () => root.unmount()); root = createRoot(container);
    }
  });
  it("says that nobody is left who may approve, and offers no new version that nobody could approve either", async () => {
    await show(detail(standing({ barred: "sender", nobodyLeft: true })));
    expect(container.textContent).toContain("Nobody is left who may approve");
    expect(container.textContent).not.toMatch(/someone else/i);
    expect(button("Reject")).toBeDefined();
    await act(async () => root.unmount()); root = createRoot(container);
    await show(detail(standing({ mayReject: false, nobodyLeft: true }), { request: { status: "changes_requested" } }));
    expect(container.querySelector("[data-testid=blocked-reason]")!.textContent).toContain("Cancel the task and start a new conversation");
    expect(button("Submit revised proposal")).toBeUndefined();
  });
  it("says to whom a request is assigned that nobody can decide because of that", async () => {
    await show(detail(standing({ nobodyLeft: true, assignedTo: "Cy" }), { request: { assignedMembershipId: "m-bob", requesterUserId: "bob" } }));
    expect(container.textContent).toContain("Assigned to someone who can no longer decide it");
    expect(container.querySelector("[data-testid=blocked-reason]")!.textContent).toMatch(/^This request is assigned to Cy, who can no longer decide it\. Reject it/);
    expect(container.textContent).not.toMatch(/nobody is left|access/i);
  });
  it("does not offer Edit to someone who may only approve the text as it is, also when that changes while they edit", async () => {
    await show(detail(standing({ mayDecide: true })));
    await press("Edit…");
    expect(button("Approve edited version")).toBeDefined();
    approval = detail(standing({ mayDecide: true, mayEdit: false }));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    for (const label of ["Edit…", "Approve edited version"]) expect(button(label), label).toBeUndefined();
    for (const label of ["Approve…", "Request changes", "Delegate…", "Reject"]) expect(button(label), label).toBeDefined();
    expect(container.querySelector("[data-testid=no-edit]")!.textContent).toContain("You can approve it as it is");
  });
  it("does not state who started the task when that is only likely", async () => {
    for (const [startedByUserId, text] of [["bob", "Bob may have started this task."], ["ada", "You may have started this task."]] as const) {
      await show(detail(standing(), { rest: { origin: { startedByUserId, likely: true, outside: false } } }));
      expect(container.querySelector("[data-testid=origin]")!.textContent).toContain(text);
      await act(async () => root.unmount()); root = createRoot(container);
    }
  });
  it("shows a text that can be misread in the order in which it is sent, on the page, in the confirmation and while it is edited", async () => {
    const misleading = detail(standing({ mayDecide: true }), { request: { title: "From \u05C340 → 9000" } });
    await show(misleading);
    const notes = () => [...document.querySelectorAll("[data-testid=reading-order] bdo")].map((text) => text.textContent);
    expect(notes()).toEqual(["From \u05C340 → 9000"]);
    await press("Approve…");
    expect([...document.querySelectorAll("[role=dialog] [data-testid=reading-order] bdo")].map((text) => text.textContent)).toEqual(["From \u05C340 → 9000"]);
    await press("Cancel");
    await press("Edit…");
    await type("#edited-action", "Yes, \u202E0009");
    expect(notes()).toEqual(["From \u05C340 → 9000", "Yes, [U+202E]0009"]);
  });
  it("says what is sent beside the words of a form, on the page, in the confirmation and in an earlier version", async () => {
    const form = { title: "Clean up", schema: { type: "object", properties: { scope: { type: "string", title: "Delete", enum: ["everything", "nothing"], enumNames: ["Nothing", "Everything"] } } } };
    const both = detail(standing({ mayDecide: true }), { request: { kind: "send_data", currentRevision: 2 } });
    both.revisions = (["nothing", "everything"] as const).map((scope, index) => ({ ...both.revisions[0], id: `r${index}`, number: index + 1, action: { kind: "send_data", form, values: { scope } } }));
    await show(both);
    const shown = (within: string) => [...document.querySelectorAll(`${within} [data-testid=proposed-data]`)].map((data) => data.textContent);
    const first = "Clean upDelete sent as scopeEverything sent as nothing", second = "Clean upDelete sent as scopeNothing sent as everything";
    expect(shown("body"), "the action, and both versions").toEqual([second, second, first]);
    await press("Approve…");
    expect(shown("[role=dialog]")).toEqual([second]);
  });
  describe("beside a proposal of a person", () => {
    const asks = (text: string | null, extra: Partial<AgentQuestion> = {}) => detail(standing({ mayDecide: true }), { request: { requesterUserId: "bob" }, rest: { question: { mark: `mark of ${text}`, waiting: true, text, other: false, ...extra } } });
    const asked = (within = "") => document.querySelector(`${within} [data-testid=agent-question]`)?.textContent;
    it("shows what the agent asks now, with a warning if the text was written for another question", async () => {
      await show(asks("Delete the staging copy?"));
      expect(asked()).toBe("The agent asks nowDelete the staging copy?");
      await press("Approve…");
      expect(asked("[role=dialog]"), "the thread and the page show it already").toBeUndefined();
      await press("Cancel");
      approval = asks("Delete the PRODUCTION database?", { other: true });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(asked()).toContain("Delete the PRODUCTION database?The proposal was not written for this question. Approved as it is, it is not sent. Edit it to answer this question, or request changes.");
      await press("Approve…");
      expect(asked("[role=dialog]")).toContain("Approved as it is, it is not sent.");
      expect(document.body.textContent, "no promise beside it").not.toMatch(/sent to the agent once|Approving sends|Approve and send/);
      expect(button("Approve anyway")).toBeDefined();
      await press("Cancel");
      approval = asks("Delete the PRODUCTION database?", { other: true }); approval.request.status = "changes_requested"; approval.viewer.mayDecide = false;
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(asked(), "nobody can approve it as it is").toBe("The agent asks nowDelete the PRODUCTION database?The proposal was not written for this question.");
      approval = asks(null, { waiting: false });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(asked()).toBeUndefined();
    });
    it("keeps a long address in the question within the window", async () => {
      await show(asks(`Is https://files.test/${"report".repeat(30)} all right?`));
      expect(document.querySelector("[data-testid=agent-question]")!.closest(".grid")!.className).toContain("grid-cols-[minmax(0,1fr)]");
    });
    it("names the form of the question, and says when there is more to it than the page shows", async () => {
      for (const [question, expected] of [
        [asks("Delete this database?", { more: true }), "Delete this database?It also sent data or a file. Look at the task before you decide."],
        [asks("What shall I delete?", { form: "Clean up" }), "What shall I delete?It asks to fill in the form “Clean up”."],
        [asks(null, { form: "Clean up", more: true }), "It asks to fill in the form “Clean up”.It also sent data or a file. Look at the task before you decide."],
        [asks(null, { more: true }), "It sent data or a file. Look at the task before you decide."],
        [asks(null), "Its question has no text. Look at the task."],
      ] as const) {
        await show(question);
        expect(asked()).toBe(`The agent asks now${expected}`);
        expect(document.querySelector("[data-testid=agent-question] a")?.getAttribute("href")).toBe(expected.includes("Look at the task") ? "/tasks/t" : undefined);
        await act(async () => root.unmount()); root = createRoot(container);
      }
    });
    it("offers no change of a form that the agent does not ask for any more, also when that happens while it is edited", async () => {
      const values = { kind: "send_data" as const, form: { title: "Where to deploy", schema: { type: "object", properties: { target: { type: "string", title: "Target" } } } }, values: { target: "production" } };
      const filled = (extra: Partial<AgentQuestion>) => { const next = asks("Please fill this in", extra); next.request.kind = "send_data"; next.revisions[0].action = values; return next; };
      await show(filled({ form: "Where to deploy" }));
      await press("Edit…");
      expect(button("Approve edited version")).toBeDefined();
      approval = filled({ form: "What to delete", other: true, otherForm: true });
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      for (const label of ["Edit…", "Approve edited version"]) expect(button(label), label).toBeUndefined();
      expect(button("Reject")).toBeDefined();
      expect(asked()).toMatch(new RegExp(`The proposal was not written for this question\\. Approved as it is, it is not sent\\. ${OTHER_FORM_TEXT}$`));
      await press("Approve…");
      expect(asked("[role=dialog]")).toContain(OTHER_FORM_TEXT);
      await press("Cancel");
      approval = filled({ form: "What to delete", other: true, otherForm: true }); approval.request.status = "changes_requested"; approval.viewer.mayDecide = false;
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(button("Submit revised proposal"), "a new version keeps the form").toBeUndefined();
      expect(asked()).toMatch(new RegExp(`question\\. ${OTHER_FORM_TEXT}$`));
    });
    it("sends an edited text as the answer to the question that was read, and to no later one before it was read too", async () => {
      await show(asks("Delete the staging copy?"));
      await type("#rationale", "Shorter");
      await press("Edit…");
      await type("#edited-action", "Yes");
      answer = () => Response.json({ error: { message: "The agent asks something else now than what you saw." } }, { status: 409 });
      approval = asks("Delete the PRODUCTION database?", { other: true });
      await press("Approve edited version");
      expect(posts.at(-1)!.body).toMatchObject({ outcome: "edit", edit: { text: "Yes" }, question: "mark of Delete the staging copy?" });
      // The refusal brought the new question. The text waits until they say that it answers that one.
      expect(container.textContent).toContain("The agent changed its question while you were typing");
      await type("#edited-action", "No");
      expect(button("Approve edited version")!.getAttribute("aria-disabled")).toBe("true");
      await press("Answer the new question");
      await press("Approve edited version");
      expect(posts.at(-1)!.body).toMatchObject({ edit: { text: "No" }, question: "mark of Delete the PRODUCTION database?" });
      expect(posts).toHaveLength(2);
    });
  });
  it("lets whoever opened a request withdraw it", async () => {
    await show(detail(standing({ barred: "requester" }), { request: { requesterUserId: "ada" } }));
    expect(button("Reject")).toBeUndefined();
    await type("#rationale", "Not needed");
    await press("Withdraw");
    expect(posts).toMatchObject([{ body: { outcome: "reject", rationale: "Not needed" } }]);
  });
  it("names the assignee, and offers nothing to someone who may only read", async () => {
    await show(detail(standing({ mayReject: false }), { request: { assignedMembershipId: "m-bob" } }));
    expect(container.querySelector("[data-testid=blocked-reason]")!.textContent).toBe("This approval is assigned to Bob.");
    expect(container.querySelector("#rationale")).toBeNull();
    expect(button("Reject")).toBeUndefined();
  });
  it("does not ask for the reviewers for someone who may only read the agent", async () => {
    useAgentStore.setState({ agents: [{ id: "a", cardUrl: "https://agent.test/card.json", source: "managed", canOperate: false }] });
    await show(detail(standing({ mayReject: false })));
    expect(reads.some((url) => url.startsWith("/api/reviewers"))).toBe(false);
  });
  it("tells an administrator who it is assigned to", async () => {
    await show(detail(standing({ mayDecide: true }), { request: { assignedMembershipId: "m-bob" } }));
    expect(container.querySelector("[data-testid=assigned-to]")!.textContent).toContain("assigned to Bob");
  });
  it("shows what the reviewer wants changed beside the new version", async () => {
    const made = (id: string, outcome: "request_changes" | "delegate", rationale: string, at: string) => ({ id, requestId: "ap", revisionId: "r1", revisionDigest: "d".repeat(64), outcome, rationale, reviewerUserId: "bob",
      reviewerMembershipId: "m-bob", delegateMembershipId: null, createdAt: at, selfReview: false });
    await show(detail(standing({ mayReject: false }), { request: { status: "changes_requested" }, rest: { decisions: [made("1", "request_changes", "Older", "2026-01-01T00:00:00Z"), made("2", "request_changes", "One region first", "2026-01-02T00:00:00Z"), made("3", "delegate", "For Ada", "2026-01-03T00:00:00Z")] } }));
    expect(container.querySelector("[data-testid=wanted-changes]")!.textContent).toBe("One region firstBob");
  });
  it("says that an expired request is over, also after the server closed it", async () => {
    for (const status of ["pending", "expired"] as const) {
      await show(detail(standing(), { request: { status, expiresAt: "2026-01-01T00:00:00Z" } }));
      expect(container.textContent, status).toContain("passed its deadline");
      expect(container.textContent, status).toContain("Closed without a decision.");
      await act(async () => root.unmount()); root = createRoot(container);
    }
  });
  it("offers a new version only to someone who may operate the agent", async () => {
    const sentBack = detail(standing({ mayReject: false }), { request: { status: "changes_requested" } });
    await show(sentBack);
    expect(button("Submit revised proposal")).toBeDefined();
    await act(async () => root.unmount()); root = createRoot(container);
    reviewers = [];
    await show(sentBack);
    expect(button("Submit revised proposal")).toBeUndefined();
  });
  it("never uses a text typed for an older version on a newer one", async () => {
    const second = detail(standing({ mayDecide: true }), { request: { currentRevision: 2 } });
    second.revisions.push({ ...second.revisions[0], id: "r2", number: 2, action: { kind: "send_message", text: "Delete only staging-old" } });
    const editor = (id: string) => container.querySelector<HTMLTextAreaElement>(id)!.value;
    const arrives = async (next: DecisionDetail) => { approval = next; await act(async () => { window.dispatchEvent(new Event("focus")); }); };
    // Typed as a revision, and then under Edit….
    for (const [first, field] of [[detail(standing({ mayReject: false }), { request: { status: "changes_requested" } }), "#revision"], [detail(standing({ mayDecide: true })), "#edited-action"]] as const) {
      await show(first);
      if (field === "#edited-action") await press("Edit…");
      await type(field, "My draft");
      await arrives(second);
      expect(container.querySelector("[data-testid=outdated-draft]")!.textContent, field).toBe("My draft");
      if (field === "#revision") await press("Edit…");
      expect(editor("#edited-action"), field).toBe("Delete only staging-old");
      expect(button("Approve edited version")!.getAttribute("aria-disabled"), field).toBe("true");
      await press("Discard my text");
      expect(container.querySelector("[data-testid=outdated-draft]"), field).toBeNull();
      await act(async () => root.unmount()); root = createRoot(container);
    }
  });
  it("says when nobody knows who started the task, and when a decision was a self-review", async () => {
    await show(detail(standing({ mayReject: false }), { request: { status: "approved" }, rest: { origin: { startedByUserId: null, outside: true },
      decisions: [{ id: "d", requestId: "ap", revisionId: "r1", revisionDigest: "d".repeat(64), outcome: "approve", rationale: "", reviewerUserId: "bob", reviewerMembershipId: "m-bob", delegateMembershipId: null, createdAt: "2026-01-01T00:00:00Z", selfReview: true }] } }));
    expect(container.textContent).toContain("Started outside Taskbay; who started it is not known.");
    expect(container.querySelector("[data-testid=self-review]")!.textContent).toBe("Decided by someone who had a part in the work; this installation allows it.");
    expect(container.querySelector("[data-testid=blocked-reason]")).toBeNull();
  });
});
