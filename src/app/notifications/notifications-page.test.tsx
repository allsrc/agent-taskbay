// @vitest-environment jsdom
import { act, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { NotificationView } from "@/shared/notification-types";
import NotificationsPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, href, onClick }: { children: ReactNode; href: string; onClick?: () => void }) => <a href={href} onClick={(event: MouseEvent) => { event.preventDefault(); onClick?.(); }}>{children}</a> }));
vi.mock("@/lib/task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.unstubAllGlobals());

const id = "123e4567-e89b-12d3-a456-426614174000";
const note = (extra: Partial<NotificationView>): NotificationView => ({ id: "n", kind: "approval.requested", title: "Delete staging", body: "", link: `/approvals/${id}`, taskId: null, createdAt: "2026-01-01T00:00:00Z", readAt: null, resolved: false, ...extra });

it("asks for action only while something is left to do, and marks an item read when it is opened", async () => {
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") { posts.push(JSON.parse(String(init.body))); return Response.json({}); }
    return Response.json({ items: [note({ id: "open", readAt: "2026-01-01T00:00:00Z" }), note({ id: "closed", resolved: true }), note({ id: "told", kind: "task.finished" })], next: null, unread: 2 });
  }));
  const container = document.createElement("div"), root = createRoot(container);
  await act(async () => root.render(<NotificationsPage />));
  const [open, closed, told] = [...container.querySelectorAll("li a")] as HTMLAnchorElement[];
  expect(open.getAttribute("href")).toBe(`/approvals/${id}`);
  expect(open.textContent, "read, but still to be decided").toContain("Action");
  expect(closed.textContent).not.toContain("Action"); expect(closed.textContent).toContain("done");
  expect(told.textContent).not.toMatch(/Action|done/);
  await act(async () => { open.click(); closed.click(); });
  expect(posts).toEqual([{ ids: ["closed"] }]);
  await act(async () => root.unmount());
});
