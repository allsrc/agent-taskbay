// @vitest-environment jsdom
import { act, Suspense, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionProvider } from "@/components/session-context";
import { STRUCTURED_FORM_MEDIA_TYPE } from "@/shared/structured-form";
import type { DurableTaskView, ThreadMessage } from "@/shared/task-types";
import TaskPage from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a> }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const said = (id: string, role: ThreadMessage["role"], part: Partial<ThreadMessage["parts"][number]>, extra: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id, role, timestamp: "", parts: [{ id: `${id}-p`, kind: "text", value: "", mediaType: "text/plain", ...part }], ...extra });
const form = { title: "Where to", submitLabel: "Go", schema: { type: "object", properties: { env: { type: "string", title: "Environment" } } } };
const task: DurableTaskView = { localId: "own", taskId: "remote-1", agentId: "a", agentName: "Deployer", tenant: "", contextId: "ctx", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", canOperate: true, cancelable: true,
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", artifacts: [], referenceLinks: {}, messages: [
    said("m1", "user", { value: "Deploy it" }, { sender: { userId: "ada", name: "Ada" } }),
    said("m2", "agent", { kind: "data", value: form, mediaType: STRUCTURED_FORM_MEDIA_TYPE }, { fromStatus: true }),
    said("m3", "user", { kind: "data", value: { env: "staging" }, mediaType: "application/json" }, { sender: { userId: "bob", name: "Bob", approvalId: "ap" } }),
    said("m4", "user", { value: "From elsewhere" }),
  ] };
let container: HTMLDivElement, root: Root, shown: DurableTaskView, decisions: unknown[], execution: string;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container); shown = task; decisions = [];
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("conversationOf=")) return Response.json({ decisions: [], block: null });
    if (url === "/api/decisions/ap") return Response.json({ executions: [{ status: execution }] });
    if (url.startsWith("/api/decisions")) return Response.json({ decisions });
    if (url.includes("/workflow")) return Response.json({ assignment: null, events: [], notes: [], people: {}, viewer: { userId: "ada", membershipId: "m", role: "operator" } });
    if (url.startsWith("/api/audit")) return Response.json({ entries: [], people: {}, agents: {}, context: {}, next: null, viewer: { userId: "ada", membershipId: "m", role: "operator" } });
    if (url.startsWith("/api/reviewers")) return Response.json({ reviewers: [] });
    return Response.json({ task: shown });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
async function show() {
  const params = Promise.resolve({ taskId: "own" }); await act(async () => { await params; });
  await act(async () => root.render(<SessionProvider session={{ userId: "ada", displayName: "Ada", role: "operator", development: false }}><Suspense><TaskPage params={params} /></Suspense></SessionProvider>));
}
const button = (label: string) => [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
const history = () => [...[...container.querySelectorAll("section")].find((section) => section.querySelector("h2")?.textContent === "History")!.querySelectorAll("li")].map((item) => item.textContent!);

it("names who wrote each message and words forms and answers", async () => {
  await show();
  const [first, asked, answered, unknown] = history();
  expect(first).toMatch(/^You/); expect(first).toContain("Deploy it");
  expect(asked).toMatch(/^Deployer/); expect(asked).toContain("Asked to fill in: Where to");
  expect(answered).toMatch(/^Bob · by approval/); expect(answered).toContain("Filled in: Where to"); expect(answered).toContain("Environment sent as envstaging");
  expect(unknown).toMatch(/^Unknown sender/);
  expect(container.textContent).not.toContain("[data ·");
  expect(container.textContent).toContain("Waiting for your input");
});
it("shows only what the server says this person may do", async () => {
  await show();
  for (const label of ["Subscribe", "Cancel task", "Request approval", "Claim", "Add note"]) expect(button(label), label).toBeDefined();
  await act(async () => root.unmount()); root = createRoot(container);
  shown = { ...task, canOperate: false };
  await show();
  for (const label of ["Subscribe", "Cancel task", "Request approval", "Claim", "Add note"]) expect(button(label), label).toBeUndefined();
});
it("does not ask for an answer while an approved one is on its way", async () => {
  decisions = [{ id: "ap", title: "Delete it", status: "approved", requesterUserId: null, expiresAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }, { id: "old", title: "Before", status: "rejected", requesterUserId: null, expiresAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }];
  execution = "dispatching";
  await show();
  expect(container.textContent).toContain("The approved answer is on its way to the agent.");
  expect(container.textContent).not.toContain("Waiting for your input");
  execution = "succeeded";
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(container.textContent).toContain("Waiting for your input");
});
it("does not offer a request of your own while the agent waits for a decision on its request", async () => {
  decisions = [{ id: "ap", title: "Delete it", status: "pending", requesterUserId: null, expiresAt: new Date(Date.now() + 60_000).toISOString(), updatedAt: "2026-01-01T00:00:00Z" }];
  await show();
  expect(button("Request approval")).toBeUndefined();
  expect(container.textContent).toContain("once the agent's own request is decided");
});
