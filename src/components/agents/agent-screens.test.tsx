// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AgentsLayout from "@/app/agents/layout";
import DiscoverPage from "@/app/discover/page";
import { SessionProvider } from "@/components/session-context";
import type { DiscoveryStatusView } from "@/lib/browse-tasks";
import type { AgentApprovalsView } from "@/shared/agent-approvals";
import type { CatalogEntry } from "@/shared/agent-types";
import type { ConnectionView } from "@/shared/connection-interface";
import { useAgentStore } from "@/store/agent-store";
import { AgentDetail } from "./agent-detail";
import { BrowseTasksPanel } from "./browse-tasks-panel";

const router = { push: vi.fn(), replace: vi.fn() };
let query = "";
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/agents", useSearchParams: () => new URLSearchParams(query) }));
vi.mock("next/link", () => ({ default: ({ children, href, title, className }: { children: ReactNode; href: string; title?: string; className?: string }) => <a href={href} title={title} className={className}>{children}</a> }));
vi.mock("@/components/patterns/responsive-dialog", () => ({ ResponsiveDialog: ({ open, title, children }: { open: boolean; title: ReactNode; children: ReactNode }) => open ? <div role="dialog">{title}{children}</div> : null }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const connection = (binding: string | null): ConnectionView => ({ binding, interfaceUrl: null, protocolVersion: null, tenant: "", tenants: [], pinned: false, negotiated: [], ignored: [], required: [], unsupportedRequired: [] });
const card = (name: string, protocolBinding = "JSONRPC") => ({ name, version: "1", description: "", capabilities: { streaming: true }, supportedInterfaces: [{ url: "https://agent.test/a2a", protocolBinding, protocolVersion: "1.0" }], skills: [] });
const entry = (id: string, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({ id, cardUrl: `https://${id}.test/card.json`, source: "managed", card: card(id), connection: connection("JSONRPC"),
  extensions: { required: [], unsupportedRequired: [], override: false }, canOperate: true, reachable: true, checking: false, checkedAt: "2026-01-01T00:00:00Z", reachedAt: "2026-01-01T00:00:00Z", ...extra });
const grpcOnly = entry("remote", { card: card("remote", "GRPC"), connection: connection(null) });
const discovery: DiscoveryStatusView = { mode: "browse", effectiveMode: "browse", cap: "browse", historyDays: 7, pausedReason: null, listing: "unknown", auto: null, canBrowse: true };

let container: HTMLDivElement, root: Root;
let agents: CatalogEntry[], approvals: AgentApprovalsView | null, failure: string | null, requests: string[];
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  agents = []; approvals = null; failure = null; requests = []; query = "";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${url}`);
    if (failure) return Response.json({ error: { message: failure } }, { status: 500 });
    if (url === "/api/agents") return Response.json({ agents });
    if (url.endsWith("/discovery")) return Response.json(discovery);
    if (url.endsWith("/approval-audience")) return Response.json(approvals);
    if (url.includes("/remote-tasks")) return Response.json({ rows: [], nextPageToken: "next", dropped: 0 });
    return Response.json({});
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const show = async (role: string, children: ReactNode) => {
  await act(async () => { await useAgentStore.getState().refresh(); });
  await act(async () => root.render(<SessionProvider session={{ userId: "someone", displayName: "Someone", role, development: false }}>{children}</SessionProvider>));
};
const text = () => container.textContent ?? "";
const actions = () => [...container.querySelectorAll("button, a")].map((item) => item.textContent?.trim() || item.getAttribute("aria-label") || "").filter(Boolean);
const type = (label: string, value: string) => act(async () => {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("the agent list", () => {
  it("says what is wrong with an agent, and offers Add agent to administrators only", async () => {
    agents = [entry("fine"), grpcOnly, entry("gone", { reachable: false }), { id: "new", cardUrl: "https://new.test/card.json", source: "managed", reachable: null, checking: true }];
    await show("operator", <AgentsLayout>detail</AgentsLayout>);
    expect([...container.querySelectorAll("a")].map((row) => row.querySelector(".sr-only")?.textContent)).toEqual(["Reachable", "Not supported", "Unreachable", "Checking"]);
    expect(text()).toContain("new.test");
    expect(actions()).not.toContain("Add agent");
    await show("admin", <AgentsLayout>detail</AgentsLayout>);
    expect(actions()).toContain("Add agent");
  });

  it("does not open the connect dialog for someone who cannot connect", async () => {
    query = "connect=1";
    await show("viewer", <AgentsLayout>detail</AgentsLayout>);
    expect(text()).not.toContain("Connect an agent");
    expect(text()).toContain("An administrator gives you access");
    await show("admin", <AgentsLayout>detail</AgentsLayout>);
    expect(text()).toContain("Connect an agent");
  });

  it("says so when a search finds nothing", async () => {
    agents = [entry("fine")];
    await show("admin", <AgentsLayout>detail</AgentsLayout>);
    await type("Search agents", "zzz");
    expect(text()).toContain("No agent matches “zzz”.");
    await type("Search agents", "fin");
    expect(text()).not.toContain("No agent matches");
  });

  it("keeps the last list when a later read fails, and offers to try again", async () => {
    agents = [entry("fine")];
    await show("admin", <AgentsLayout>detail</AgentsLayout>);
    failure = "The database is down.";
    await act(async () => { await useAgentStore.getState().refresh(); });
    expect(text()).toContain("This list may be out of date. The database is down.");
    expect(text()).toContain("fine");
    expect(actions()).toContain("Try again");
  });
});

describe("the agent page", () => {
  const page = async (role: string, agent: CatalogEntry) => {
    agents = [agent];
    await show(role, null);
    await show(role, <AgentDetail agent={useAgentStore.getState().agents[0]} />);
  };

  it("gives an administrator every setting", async () => {
    await page("admin", entry("fine"));
    for (const action of ["Remove", "Refresh Agent Card", "Start chat", "Save"]) expect(actions()).toContain(action);
    expect(text()).toContain("Stream replay");
    expect(container.querySelector('[role="radiogroup"]')).not.toBeNull();
  });

  it("offers someone else only what the server allows them", async () => {
    await page("operator", entry("fine"));
    expect(actions()).toEqual(["Start chat", "Refresh Agent Card", "Browse tasks"]);
    expect(text()).not.toMatch(/Nickname|Stream replay|cannot send/);
    await page("viewer", entry("fine", { canOperate: false }));
    expect(actions()).not.toContain("Start chat");
    expect(text()).toContain("You cannot send to this agent"); expect(text()).toContain("needs operate access to the whole agent");
  });

  it("says who hears of its approvals to people who may operate it, and only if the server has something to say", async () => {
    const cards = () => [...container.querySelectorAll("h2")].map((heading) => heading.textContent), asked = () => requests.some((request) => request.endsWith("/approval-audience"));
    await page("admin", entry("fine"));
    expect([asked(), cards().includes("Approvals")]).toEqual([true, false]);
    approvals = { kinds: ["slack"], shareAction: "never", skillOnly: false, why: "everyone", people: [{ name: "Ada", channels: [] }], total: 1, outside: 0, others: 0 };
    await act(async () => root.unmount()); root = createRoot(container);
    await page("operator", entry("fine"));
    expect(cards()).toContain("Approvals");
    await act(async () => root.unmount()); root = createRoot(container); requests = [];
    await page("viewer", entry("fine", { canOperate: false }));
    expect([asked(), cards().includes("Approvals")]).toEqual([false, false]);
  });

  it("offers no chat with an agent it cannot use, and says why", async () => {
    await page("admin", grpcOnly);
    expect(text()).toContain("This agent only offers gRPC, which Taskbay cannot use.");
    expect(actions()).toContain("Check now"); expect(actions()).not.toContain("Start chat"); expect(actions()).not.toContain("Browse tasks");
    await page("admin", entry("gone", { reachable: false }));
    expect(text()).toMatch(/could not be reached.*Last reached \d+d ago\. What you see below is from its last card/);
    expect(actions()).not.toContain("Start chat");
    await page("admin", { id: "never", cardUrl: "https://never.test/card.json", source: "managed", reachable: false, error: "The agent has not answered yet." });
    expect(text()).toContain("It has never answered.");
    expect(actions()).toContain("Remove");
  });

  it("asks the agent and reads the list again on Check now, and shows why it failed", async () => {
    await page("admin", entry("gone", { reachable: false }));
    requests = []; failure = "Agent network request failed.";
    await act(async () => { [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Check now"))!.click(); });
    expect(requests.slice(0, 2)).toEqual(["GET /api/agents/gone", "GET /api/agents"]);
    expect(text()).toContain("Agent network request failed.");
  });
});

describe("Find tasks", () => {
  it("offers agents that can be read, and explains one that a link names", async () => {
    agents = [grpcOnly, entry("fine")];
    await show("admin", <DiscoverPage />);
    expect([...container.querySelectorAll('select[aria-label="Agent"] option')].map((option) => option.textContent)).toEqual(["fine"]);
    query = "agent=remote";
    await act(async () => root.unmount()); root = createRoot(container);
    await show("admin", <DiscoverPage />);
    expect(text()).toContain("This agent only offers gRPC, which Taskbay cannot use.");
    expect(requests.some((request) => request.includes("remote/remote-tasks"))).toBe(false);
  });

  it("stays on the agent and keeps what was typed when the list changes", async () => {
    const shown = () => [container.querySelector<HTMLSelectElement>('select[aria-label="Agent"]')?.value, container.querySelector<HTMLInputElement>('input[aria-label="Task ID"]')?.value];
    const list = async (...next: CatalogEntry[]) => { agents = next; await act(async () => { await useAgentStore.getState().refresh(); }); };
    agents = [entry("alpha", { reachable: false }), entry("beta")];
    await show("admin", <DiscoverPage />);
    await type("Task ID", "task-123");
    await list(entry("alpha"), entry("beta"));
    expect(shown()).toEqual(["beta", "task-123"]);
    // It stops answering: the reason is shown above, and the work stays.
    await list(entry("alpha"), entry("beta", { reachable: false }));
    expect(text()).toContain("This agent could not be reached"); expect(text()).not.toContain("from its last card");
    expect(shown()).toEqual(["beta", "task-123"]);
    await list(entry("alpha"), entry("beta"));
    expect(text()).not.toContain("could not be reached");
    expect(shown()).toEqual(["beta", "task-123"]);
    // Removed: only then another agent takes its place.
    await list(entry("alpha"));
    expect(shown()).toEqual(["alpha", ""]);
  });

  it("asks the agent once for a typed context ID, from the first page", async () => {
    vi.useFakeTimers();
    await act(async () => root.render(<BrowseTasksPanel agentId="fine" />));
    const reads = () => requests.filter((request) => request.includes("remote-tasks"));
    await act(async () => { [...container.querySelectorAll("button")].find((button) => button.textContent === "Next")!.click(); });
    expect(reads().at(-1)).toContain("pageToken=next");
    const before = reads().length;
    for (const value of ["c", "ct", "ctx", "ctx-1"]) { await type("Context ID", value); await act(async () => { await vi.advanceTimersByTimeAsync(100); }); }
    expect(reads()).toHaveLength(before);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(reads().slice(before)).toEqual(["GET /api/agents/fine/remote-tasks?contextId=ctx-1"]);
  });
});
