// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DurableTaskView } from "@/shared/task-types";
import { useTaskStore } from "@/store/task-store";
import FlowsPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: ReactNode; href: string }) => <a href={href}>{children}</a> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const task = (id: string, contextId: string, title: string, minute: number, builds: string[] = []): DurableTaskView => ({ localId: `local-${id}`, taskId: id, agentId: "a", agentName: "Invoices", tenant: "", contextId, kind: "task", title, referenceLinks: {},
  state: "TASK_STATE_WORKING", artifacts: [], createdAt: `2026-01-01T00:0${minute}:00Z`, updatedAt: `2026-01-01T00:0${minute}:00Z`,
  messages: [{ id: `${id}-m`, role: "user", timestamp: "", parts: [{ id: "p", kind: "text", value: title, mediaType: "text/plain" }], referenceTaskIds: builds }] });
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const tasks = [task("1", "big", "April", 1), task("2", "big", "Both months", 2, ["1"]), task("3", "small", "Bank fees", 9)];
  useTaskStore.setState({ tasks: Object.fromEntries(tasks.map((item) => [item.localId, item])), loaded: true });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

it("starts with the conversation that has the most tasks and shows the one that is picked", async () => {
  await act(async () => root.render(<FlowsPage />));
  const select = container.querySelector("select")!, cards = () => [...container.querySelectorAll('a[href^="/tasks/"]')].map((card) => card.getAttribute("href"));
  expect([...select.querySelectorAll("optgroup")].map((group) => [group.label, group.textContent])).toEqual([["With several tasks", "April · Invoices"], ["With one task", "Bank fees · Invoices"]]);
  expect(cards()).toEqual(["/tasks/local-1", "/tasks/local-2"]);
  expect(container.querySelector('a[href="/tasks/local-2"]')!.textContent).toContain("Builds onApril");
  await act(async () => { select.value = select.querySelectorAll("option")[1].value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(cards()).toEqual(["/tasks/local-3"]);
});
