// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversation } from "@/components/chat/conversation";
import { ChatLanding } from "@/components/chat/chat-landing";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { SessionProvider } from "@/components/session-context";
import { conversationKey } from "@/lib/conversations";
import { navigationStarted } from "@/lib/pending-navigation";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "@/lib/chat-activity";
import type { CatalogEntry } from "@/shared/agent-types";
import type { DecisionRequestView, ExecutionStatus } from "@/shared/decision-types";
import { STRUCTURED_FORM_EXTENSION_URI, STRUCTURED_FORM_MEDIA_TYPE } from "@/shared/structured-form";
import type { DurableTaskView, ThreadMessage } from "@/shared/task-types";
import { useAgentStore } from "@/store/agent-store";
import { useTaskStore } from "@/store/task-store";

let path = "/chat";
const router = { push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => path }));
vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a> }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const agent = (extra: Partial<CatalogEntry> = {}): CatalogEntry => ({ id: "agent", cardUrl: "https://agent.test/card.json", source: "managed", canOperate: true, reachable: true,
  connection: { binding: "JSONRPC", interfaceUrl: null, protocolVersion: null, tenant: "", tenants: [], pinned: false, negotiated: [], ignored: [], required: [], unsupportedRequired: [] },
  card: { name: "Deployer", version: "1", capabilities: { extensions: [{ uri: STRUCTURED_FORM_EXTENSION_URI }] }, skills: [{ id: "s", name: "Deploy", description: "Deploys things", examples: [] }] }, ...extra });
const said = (id: string, role: ThreadMessage["role"], value: string, extra: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id, role, timestamp: "", parts: [{ id: `${id}-t`, kind: "text", value, mediaType: "text/plain" }], ...extra });
const data = (value: unknown, mediaType = "application/json") => ({ id: "d", kind: "data" as const, value, mediaType });
const task = (id: string, minute: number, question: ThreadMessage["parts"][number], extra: Partial<DurableTaskView> = {}): DurableTaskView => ({
  localId: `local-${id}`, taskId: id, agentId: "agent", agentName: "Deployer", tenant: "", contextId: "ctx", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", artifacts: [], referenceLinks: {},
  createdAt: `2026-01-01T00:0${minute}:00Z`, updatedAt: `2026-01-01T00:0${minute}:00Z`,
  messages: [said(`${id}-u`, "user", `Start ${id}`), { id: `${id}-a`, role: "agent", fromStatus: true, timestamp: "", parts: [question] }], ...extra });
const form = data({ title: "Where to", submitLabel: "Deploy now", schema: { type: "object", properties: { env: { type: "string", title: "Environment", default: "staging" } } } }, STRUCTURED_FORM_MEDIA_TYPE);
const held: ConversationApprovals = { block: { kind: "approval_open", hidden: 0, requests: [{ id: "ap", taskId: "local-one", title: "Delete it", status: "pending", expiresAt: "2030-01-01T00:00:00Z" }] },
  decisions: [{ id: "ap", taskId: "local-one", title: "Delete it", summary: "", risk: "high", status: "pending", expiresAt: "2030-01-01T00:00:00Z", viewer: { mayDecide: true, mayReject: true, barred: null } } as unknown as ConversationApprovals["decisions"][number]] };

let container: HTMLDivElement, root: Root, approvals: ConversationApprovals, agents: CatalogEntry[], sent: Array<Record<string, unknown>>, answer: () => Response;
/** What a task's own page adds to it, by local ID. */
let details: Record<string, Partial<DurableTaskView>>;
/** The approvals of a waiting task, and how far the text of the newest one got. */
let closed: Array<Partial<DecisionRequestView>>, delivery: ExecutionStatus;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  approvals = { decisions: [], block: null }; agents = [agent()]; details = {}; closed = []; delivery = "pending"; sent = []; answer = () => new Response("event: end\ndata: {}\n\n"); router.push.mockClear();
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollTo = () => undefined; window.scrollTo = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/agents") return Response.json({ agents });
    if (url.startsWith("/api/decisions?conversationOf=")) return Response.json(approvals);
    if (url.startsWith("/api/decisions?taskId=")) return Response.json({ decisions: closed });
    if (url.startsWith("/api/decisions/")) return Response.json({ executions: [{ status: delivery }] });
    if (url.endsWith("/stream")) { sent.push(JSON.parse(String(init?.body))); return answer(); }
    return Response.json({ task: details[url.replace("/api/tasks/", "")] ?? {} });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const render = (children: ReactNode) => act(async () => root.render(<SessionProvider session={{ userId: "ada", displayName: "Ada", role: "operator", development: false }}>{children}</SessionProvider>));
async function show(tasks: DurableTaskView[]) {
  path = `/chat/${conversationKey(tasks[0])}`;
  await act(async () => { useTaskStore.setState({ tasks: Object.fromEntries(tasks.map((item) => [item.localId, item])), loaded: true }); await useAgentStore.getState().refresh(); });
  await render(<Conversation />);
}
const button = (name: string) => [...container.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name);
const press = (name: string) => act(async () => { button(name)!.click(); });
const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
const write = (value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value); box().dispatchEvent(new Event("input", { bubbles: true })); });

describe("an answer", () => {
  const older = task("one", 1, data({ options: ["Staging", "Production"] }));
  const newer = task("two", 2, form);
  it("goes to the task that asked, not to the one chosen under Send to", async () => {
    await show([older, newer]);
    expect(container.querySelector("input[name=reply-target]:checked")!.parentElement!.textContent).toContain("Start two");
    await press("Staging");
    expect(sent[0]).toMatchObject({ taskId: "one", parts: [{ text: "Staging" }] });
    // The newest comes first.
    await act(async () => container.querySelectorAll<HTMLInputElement>("input[name=reply-target]")[1].click());
    expect(container.querySelector("input[name=reply-target]:checked")!.parentElement!.textContent).toContain("Start one");
    await press("Deploy now");
    expect(sent[1]).toMatchObject({ taskId: "two", parts: [{ data: { env: "staging" } }] });
  });
  it("is worded with the form it answers, also when it failed, and is tried again on the same task", async () => {
    await show([task("one", 1, form), task("two", 2, data({ question: "Which?" }))]);
    answer = () => Response.json({ error: { kind: "agent_unavailable", message: "x" } }, { status: 502 });
    await press("Deploy now");
    const unsent = [...container.querySelectorAll("[data-testid=part-in-words]")].at(-1)!;
    expect(unsent.textContent).toContain("Where to");
    expect(unsent.textContent).toContain("Environment");
    await press("Try again");
    expect(sent.map(({ taskId }) => taskId)).toEqual(["one", "one"]);
  });
});

describe("while an approval is open", () => {
  it("hides the message box, keeps what was typed, and disables every other way to answer", async () => {
    const one = task("one", 1, data({ options: ["Staging"] })), two = task("two", 2, form);
    await show([one, two]);
    await write("Half a sentence");
    approvals = held;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.querySelector("[data-lock]")!.textContent).toContain("waiting for an approval");
    expect(container.querySelector("[data-lock] a")!.getAttribute("href")).toBe("/approvals/ap");
    expect(box().closest("[hidden]")).not.toBeNull();
    expect(button("Staging")!.disabled).toBe(true);
    expect(button("Deploy now")!.disabled).toBe(true);
    await press("New conversation");
    expect(router.push).toHaveBeenCalledWith("/chat?agent=agent");
    approvals = { decisions: [], block: null };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(box().closest("[hidden]")).toBeNull();
    expect(box().value).toBe("Half a sentence");
  });
  it("says that the approved answer is on its way when the box comes back, until it arrived", async () => {
    approvals = held;
    const asks = { ...data({ title: "Delete it" }), mediaType: APPROVAL_REQUEST_MEDIA_TYPE };
    await show([task("one", 1, asks)]);
    const notice = () => container.querySelector("[data-testid=composer-notice]")?.textContent;
    const decided = async (status: ExecutionStatus) => { approvals = { decisions: [], block: null }; closed = [{ id: "ap", title: "Delete it", status: "approved" }]; delivery = status; await act(async () => { window.dispatchEvent(new Event("focus")); }); };
    expect(notice()).toBeUndefined();
    await decided("pending");
    await act(async () => { await vi.waitFor(() => expect(notice()).toContain("The approved answer is on its way to the agent.")); });
    expect(box().disabled).toBe(false);
    await decided("failed");
    await act(async () => { await vi.waitFor(() => expect(notice()).toContain("could not be delivered")); });
  });
  it("keeps a message the server refused on screen and locks the box", async () => {
    await show([task("one", 1, data({ question: "Which?" }))]);
    answer = () => { approvals = held; return Response.json({ error: { kind: "approval_open", message: "x", details: held.block } }, { status: 409 }); };
    await write("Yes, go ahead");
    await press("Send");
    expect(container.textContent).toContain("Not sent. An approval was open in this conversation.");
    expect(container.textContent).toContain("Yes, go ahead");
    expect(container.querySelector("[data-lock]")).not.toBeNull();
    expect(button("Try again")).toBeUndefined();
    // Decided: the same message can go to the same task.
    approvals = { decisions: [], block: null };
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    answer = () => new Response("event: end\ndata: {}\n\n");
    await press("Try again");
    expect(sent[1]).toMatchObject({ taskId: "one", parts: [{ text: "Yes, go ahead" }] });
  });
  it("does not cancel a task for a restart when another task began to wait after the dialog had opened", async () => {
    details = { "local-two": { steering: [{ messageId: "two-u", commandId: "c", sentAt: "2026-01-01T00:00:00Z", outcome: "delivered" }] } };
    await show([task("one", 1, data({})), task("two", 2, data({}), { state: "TASK_STATE_WORKING" })]);
    await press("Stop and restart with this");
    const confirm = () => [...document.querySelectorAll("button")].find((item) => item.textContent === "Cancel task, then start")!;
    expect(confirm().disabled).toBe(false);
    approvals = held;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(confirm().disabled).toBe(true);
    expect(document.querySelector("[role=dialog]")!.textContent).toContain("Another task here waits for an approval. The new task would be refused");
    await act(async () => { confirm().click(); });
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/cancel"))).toBe(false);
  });
  it("asks once for the whole conversation and shows each approval under its own task", async () => {
    approvals = held;
    await show([task("one", 1, data({})), task("two", 2, data({}))]);
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith("/api/decisions"));
    expect(new Set(asked)).toEqual(new Set(["/api/decisions?conversationOf=local-one"]));
    expect(container.querySelector("#task-one [data-testid=chat-approvals]")).not.toBeNull();
    expect(container.querySelector("#task-two [data-testid=chat-approvals]")).toBeNull();
  });
});

describe("someone who may only read", () => {
  it("is told so and gets nothing that sends or cancels", async () => {
    agents = [agent({ canOperate: false })];
    await show([task("one", 1, data({ options: ["Staging"] }))]);
    expect(container.querySelector("[data-lock]")!.textContent).toContain("needs operate access");
    expect(button("Staging")!.disabled).toBe(true);
    for (const name of ["Cancel", "Load agent history", "Stop and restart with this", "New conversation"]) expect(button(name), name).toBeUndefined();
  });
  const working = (id: string, minute: number, extra: Partial<DurableTaskView> = {}) => task(id, minute, data({}), { state: "TASK_STATE_WORKING", messages: [said(`${id}-u`, "user", `Start ${id}`)], ...extra });
  const steered = (id: string) => [{ messageId: `${id}-u`, commandId: `${id}-c`, sentAt: "2026-01-01T00:00:00Z", outcome: "delivered" as const }];
  it("is told so in a conversation of a skill they may not use, although they may use another one", async () => {
    details = { "local-one": { canOperate: false } };
    await show([task("one", 1, data({ options: ["Staging"] }))]);
    expect(container.querySelector("[data-lock]")!.textContent).toContain("needs operate access");
    expect(button("Staging")!.disabled).toBe(true);
    for (const name of ["Cancel", "Load agent history"]) expect(button(name), name).toBeUndefined();
    expect(button("New conversation")).toBeDefined();
  });
  it("can still answer the tasks of their own skill beside the others", async () => {
    details = { "local-one": { canOperate: true, steering: steered("one") }, "local-two": { canOperate: false, steering: steered("two") } };
    await show([working("one", 1, { skillId: "alpha" }), working("two", 2)]);
    expect(container.querySelector("[data-lock]")).toBeNull();
    const targets = [...container.querySelectorAll("input[name=reply-target]")].map((input) => input.parentElement!.textContent);
    expect(targets).toEqual([expect.stringContaining("Start one")]);
    expect([...container.querySelectorAll("button")].filter((item) => item.textContent?.trim() === "Cancel")).toHaveLength(1);
    // A new task would not be let into this conversation, so stopping the old one for it would only lose work.
    expect(button("Stop and restart with this")).toBeUndefined();
    await write("More");
    await press("Send");
    expect(sent[0]).toMatchObject({ taskId: "one", skillId: "alpha" });
  });
  it("is not offered a restart when every new task starts a new conversation", async () => {
    details = { "local-one": { canOperate: true, steering: steered("one") } };
    await show([working("one", 1, { skillId: "s" })]);
    expect(button("Stop and restart with this")).toBeDefined();
    agents = [agent({ operableSkills: ["s"] })];
    await show([working("one", 1, { skillId: "s" })]);
    expect(button("Stop and restart with this")).toBeUndefined();
  });
});

describe("someone who may operate some skills of an agent", () => {
  const skills = ["read-only", "deploy", "restart"].map((id) => ({ id, name: `Skill ${id}`, description: "", examples: [] }));
  const finished = task("one", 1, data({}), { state: "TASK_STATE_COMPLETED", skillId: "deploy" });
  const picker = () => [...container.querySelectorAll("label")].find((label) => label.textContent!.trim().startsWith("Skill"))?.querySelector("select");
  it("chooses among exactly those for a new message, which starts a conversation of its own", async () => {
    agents = [agent({ card: { ...(agent().card as object), skills }, operableSkills: ["deploy", "restart"] })];
    details = { "local-one": { canOperate: true } };
    await show([finished]);
    expect([...picker()!.options].map((option) => [option.value, option.textContent])).toEqual([["deploy", "Skill deploy"], ["restart", "Skill restart"]]);
    await write("Go"); await press("Send");
    expect(sent[0].skillId).toBe("deploy"); expect(sent[0].contextId).toBeUndefined();
    await act(async () => { picker()!.value = "restart"; picker()!.dispatchEvent(new Event("change", { bubbles: true })); });
    await write("Again"); await press("Send");
    expect(sent[1].skillId).toBe("restart");
  });
  it("needs no skill where the whole agent may be operated", async () => {
    agents = [agent({ card: { ...(agent().card as object), skills }, operableSkills: null })];
    await show([task("one", 1, data({}), { state: "TASK_STATE_COMPLETED" })]);
    expect(picker()).toBeUndefined();
    await write("Go"); await press("Send");
    expect(sent[0].skillId).toBeUndefined(); expect(sent[0].contextId).toBe("ctx");
  });
});

describe("an agent that was removed", () => {
  it("offers nothing that would need it", async () => {
    agents = [];
    details = { "local-one": { canOperate: true } };
    await show([task("one", 1, data({ options: ["Staging"] }))]);
    expect(container.querySelector("[data-lock]")!.textContent).toContain("no longer available");
    for (const name of ["Cancel", "Load agent history", "New conversation"]) expect(button(name), name).toBeUndefined();
  });
});

describe("who wrote a message", () => {
  it("says You only to that person and names the approver of an approved text", async () => {
    await show([task("one", 1, data({}), { state: "TASK_STATE_WORKING", messages: [
      said("m1", "user", "first", { sender: { userId: "ada", name: "Ada" } }), said("m2", "user", "second", { sender: { userId: "bob", name: "Bob" } }),
      said("m3", "user", "third", { sender: { userId: "bob", name: "Bob", approvalId: "ap" } }), said("m4", "user", "fourth")] })]);
    const labels = [...container.querySelectorAll("span.self-end")].map((item) => item.textContent);
    expect(labels).toEqual(["You", "Bob", "Bob · by approval", "Unknown sender"]);
    expect(container.querySelector('a[href="/approvals/ap"]')).not.toBeNull();
  });
  const names = () => [...container.querySelectorAll("span.self-end")].map((item) => item.textContent);
  const lost = (messageId: string, text: string, sender?: ThreadMessage["sender"]) => ({ messageId, commandId: `c-${messageId}`, sentAt: "2026-01-01T00:00:00Z", outcome: "refused" as const, errorKind: "approval_open", text, sender });
  it("does not put a message that never reached its task under the name above it", async () => {
    details = { "local-one": { steering: [lost("x", "Hold on", { userId: "cleo", name: "Cleo" }), lost("y", "Wait")] } };
    await show([task("one", 1, data({}), { state: "TASK_STATE_WORKING", messages: [said("m1", "user", "first", { sender: { userId: "bob", name: "Bob" } })] })]);
    expect(names()).toEqual(["Bob", "Cleo", "Unknown sender"]);
  });
  it("shows a message that was refused after it was accepted once, as the person's own", async () => {
    await show([task("one", 1, data({}), { state: "TASK_STATE_WORKING", messages: [said("m1", "user", "first", { sender: { userId: "bob", name: "Bob" } })] })]);
    answer = () => {
      details = { "local-one": { steering: [lost(String(sent[0].messageId), "Hold on", { userId: "ada", name: "Ada" })] } };
      return Response.json({ error: { kind: "approval_open", message: "x" } }, { status: 409 });
    };
    await write("Hold on");
    await press("Send");
    expect(names()).toEqual(["Bob", "You"]);
    expect(container.textContent!.split("Hold on")).toHaveLength(2);
    expect(container.textContent).toContain("Not sent: an approval opened first");
  });
});

describe("a new chat", () => {
  const start = async () => {
    path = "/chat";
    await act(async () => { useTaskStore.setState({ tasks: {}, loaded: true }); await useAgentStore.getState().refresh(); });
    await render(<ChatLanding agentId="agent" />);
  };
  it("does not offer a skill's description as something to say", async () => {
    await start();
    expect(container.querySelector("h1")!.textContent).toBe("New chat with Deployer");
    expect(container.textContent).not.toContain("Deploys things");
  });
  it("becomes its conversation in place, and starts over for New conversation and Back", async () => {
    await start();
    const landed = task("one", 1, data({ question: "Which?" }));
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => undefined);
    answer = () => new Response(`event: snapshot\ndata: ${JSON.stringify(landed)}\n\nevent: end\ndata: {}\n\n`);
    await write("Start one");
    await press("Send");
    const address = `/chat/${conversationKey(landed)}`;
    expect(replace).toHaveBeenCalledWith(null, "", address);
    const again = () => render(<ChatLanding agentId="agent" />);
    const before = box();
    path = address; await again();
    expect(box()).toBe(before);
    expect(container.querySelector("h1")!.textContent).toBe("Start one");
    path = "/chat"; await again();
    expect(container.querySelector("h1")!.textContent).toBe("New chat with Deployer");
    path = address; await again();
    expect(container.querySelector("h1")!.textContent).toBe("Start one");
    replace.mockRestore();
  });
  it("leaves the address alone while the screen that the person opened is still loading", async () => {
    await start();
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => undefined);
    answer = () => { navigationStarted("/tasks"); return new Response(`event: snapshot\ndata: ${JSON.stringify(task("one", 1, data({})))}\n\nevent: end\ndata: {}\n\n`); };
    await write("Start one");
    await press("Send");
    await act(async () => { await vi.waitFor(() => expect(useTaskStore.getState().tasks["local-one"]).toBeDefined()); });
    expect(replace).not.toHaveBeenCalled();
    navigationStarted(window.location.href);
    replace.mockRestore();
  });
  it("leaves the address alone once the person has gone to another screen", async () => {
    await start();
    const replace = vi.spyOn(window.history, "replaceState").mockImplementation(() => undefined);
    let finish: (reply: Response) => void = () => undefined;
    const reply = new Promise<Response>((resolve) => { finish = resolve; });
    vi.mocked(fetch).mockImplementation(async (url) => (String(url).endsWith("/stream") ? reply : Response.json({ decisions: [], block: null, agents })));
    await write("Start one");
    await press("Send");
    await render(<p>Another screen</p>);
    await act(async () => { finish(new Response(`event: snapshot\ndata: ${JSON.stringify(task("one", 1, data({})))}\n\n`)); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(useTaskStore.getState().tasks["local-one"]).toBeDefined();
    expect(replace).not.toHaveBeenCalled();
    replace.mockRestore();
  });
});

describe("the agents to start a chat with", () => {
  const list = async (entries: CatalogEntry[]) => { agents = entries; path = "/chat"; await act(async () => { useTaskStore.setState({ tasks: {}, loaded: true }); await useAgentStore.getState().refresh(); }); await render(<ChatLanding />); };
  it("leads to the page of an agent that cannot be used, and leaves out those the person may only read", async () => {
    await list([agent(), agent({ id: "grpc", connection: { ...agent().connection!, binding: null } }), agent({ id: "read", canOperate: false })]);
    expect([...container.querySelectorAll("section:first-of-type a")].map((link) => link.getAttribute("href"))).toEqual(["/chat?agent=agent", "/agents/grpc"]);
    expect(container.textContent).toContain("Not supported");
  });
  it("does not ask someone to add an agent who cannot", async () => {
    await list([agent({ canOperate: false })]);
    expect(container.textContent).toContain("You can read conversations, but not start one");
    expect(container.querySelector('a[href="/agents"]')).toBeNull();
  });
});
