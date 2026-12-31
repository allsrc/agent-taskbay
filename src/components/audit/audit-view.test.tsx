// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuditEntryView, AuditPageView } from "@/shared/audit-types";
import { AuditView } from "./audit-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a> }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const entry = (key: string, extra: Partial<AuditEntryView>): AuditEntryView => ({ key, at: "2026-01-01T00:00:00Z", kind: "task.send.accepted", actorUserId: "ada", taskId: "t", agentId: "a", surface: "web", subjectId: null, data: {}, ...extra });
const page = (entries: AuditEntryView[], next: string | null, extra: Partial<AuditPageView> = {}): AuditPageView => ({ entries, next, people: {}, agents: {}, context: {}, viewer: { userId: "ada", membershipId: "m-ada", role: "operator" }, ...extra });
let container: HTMLDivElement, root: Root, role: string, reads: string[];
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container); role = "operator"; reads = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    reads.push(url);
    // Each page names only what its own entries are about.
    const shown = url.includes("cursor=") ? page([entry("2", { actorUserId: "bob" })], null, { people: { bob: "Bob" }, agents: { a: { name: "Deployer" } } })
      : page([entry("1", {})], "more", { agents: { a: { name: "Deployer" } }, context: { t: { title: "Deploy it", agentName: "Deployer", state: "TASK_STATE_WORKING" } } });
    return Response.json({ ...shown, viewer: { ...shown.viewer, role } });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
const show = () => act(async () => root.render(<AuditView taskId="t" />));
const chips = () => [...container.querySelectorAll('[role=group] button')].map((chip) => chip.textContent);
const press = (label: string) => act(async () => [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label)!.click());

it("offers the messages of a task to everyone who can read it, and changes of access to administrators only", async () => {
  await show();
  expect(chips()).toEqual(["All", "Approvals", "Ownership & notes", "Messages sent"]);
  await press("Messages sent");
  expect(reads.at(-1)).toContain("group=commands");
  await act(async () => root.unmount()); root = createRoot(container); role = "admin";
  await show();
  expect(chips()).toContain("Access & identity");
});
it("does not repeat the task on every line of its own trail", async () => {
  await show();
  expect(container.querySelector('li a[href="/tasks/t"]')).toBeNull();
});
it("names the people and agents of every page that is open, and links the task visibly", async () => {
  await act(async () => root.render(<AuditView embedded />));
  await press("Show older entries");
  expect([...container.querySelectorAll("li")].map((item) => item.querySelector("span")!.textContent)).toEqual(["You sent a message to Deployer", "Bob sent a message to Deployer"]);
  const link = container.querySelector('li a[href="/tasks/t"]')!;
  expect(link.textContent).toBe("Deploy it");
  expect(link.className.split(" "), "color alone does not mark a link inside text").toContain("underline");
});
