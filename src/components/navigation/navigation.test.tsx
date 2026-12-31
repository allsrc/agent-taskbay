// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Page } from "@/components/console/page";
import { ListPane, MasterDetail } from "@/components/console/master-detail";
import { AppShell } from "@/components/app-shell";
import ScreenError from "@/app/error";
import { SESSION_ENDED } from "@/lib/api-fetch";
import { useTaskStore } from "@/store/task-store";
import { SessionEnded, signInAgainHref, useSessionEnded } from "./session-ended";
import { EmptyState } from "@/components/a2a/primitives";
import { ScreenTitle } from "./screen-title";

let path = "/inbox";
let inbox: Array<{ needsYou: boolean }> = [];
vi.mock("next/navigation", () => ({ usePathname: () => path }));
vi.mock("@/components/chat/durable-task-sync", () => ({ DurableTaskSync: () => null }));
vi.mock("@/lib/use-server-resource", () => ({ useServerResource: (url: string) => ({ data: url.startsWith("/api/inbox") ? { items: inbox, next: null } : { unread: 0 }, loading: false, refresh: () => undefined }) }));
vi.mock("@/store/agent-store", () => ({ useAgentStore: (select: (state: unknown) => unknown) => select({ agents: [{ view: { tenant: "acme" } }], refresh: async () => undefined }) }));
vi.mock("@/components/theme/theme-toggle", () => ({ ThemeMenu: () => null, ThemeSegmented: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));

let container: HTMLDivElement, root: Root;
beforeEach(() => { path = "/inbox"; inbox = []; container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { useTaskStore.setState({ error: undefined }); await act(async () => root.unmount()); container.remove(); });
const render = (children: React.ReactNode) => act(async () => root.render(<AppShell identity={{ userId: "ada", membershipId: "m-1", displayName: "Ada", role: "admin", development: false }}>{children}</AppShell>));
const home = (detail: React.ReactNode) => <MasterDetail showDetail list={<ListPane title="Home">rows</ListPane>}>{detail}</MasterDetail>;

describe("the browser title", () => {
  it("names the open item, then the list, then the destination", async () => {
    await render(home(<Page title="Deploy to production" />));
    expect(document.title).toBe("Deploy to production · Agent Taskbay");
    await render(home(null));
    expect(document.title).toBe("Home · Agent Taskbay");
    path = "/chat/c-1"; await render(null);
    expect(document.title).toBe("Work · Agent Taskbay");
  });
});

describe("a screen that is only a message", () => {
  it("has a main heading and names the browser tab", async () => {
    await render(home(<EmptyState icon={() => null} heading="h1" title="This page isn't here" screenTitle="Page not found" />));
    expect(document.title).toBe("Page not found · Agent Taskbay");
    expect(container.querySelector("section[aria-label=Detail] h1")!.textContent).toBe("This page isn't here");
    await render(home(<EmptyState icon={() => null} title="Pick a task" />));
    expect(document.title).toBe("Home · Agent Taskbay");
  });
});

describe("the announcement of a title that comes with the data", () => {
  const announced = () => container.querySelector("p.sr-only[role=status]")!.textContent;
  it("reads out only what Next.js could not, and starts anew on the next screen", async () => {
    await render(home(null));
    path = "/tasks/1"; await render(home(null));
    expect(announced()).toBe("");
    await render(home(<ScreenTitle title="Deploy to production" />));
    expect(announced()).toBe("Deploy to production");
    path = "/tasks/2"; await render(home(null));
    expect(announced()).toBe("");
    await render(home(<ScreenTitle title="Deploy to production" />));
    expect(announced()).toBe("Deploy to production");
    path = "/tasks/3"; await render(home(<ScreenTitle title="Delete the cluster" />));
    expect(announced()).toBe("");
  });
});

describe("a screen that failed", () => {
  it.each([["/tasks", 1], ["/inbox", 0]])("offers Home on %s only where the link leads out of the error", async (open, links) => {
    path = open; vi.spyOn(console, "error").mockImplementation(() => undefined); const retry = vi.fn();
    await act(async () => root.render(<ScreenError error={new Error("Broken")} retry={retry} />));
    expect(container.querySelectorAll('a[href="/"]')).toHaveLength(links);
    await act(async () => container.querySelector("button")!.click());
    expect(retry).toHaveBeenCalledOnce(); vi.restoreAllMocks();
  });
});

describe("an ended session", () => {
  const bar = () => container.textContent!.includes("Your session ended.");
  async function endThenFocus(answer: () => Response) {
    const request = vi.fn(async () => answer()); vi.stubGlobal("fetch", request);
    await act(async () => root.render(<Shell />));
    await act(async () => { window.dispatchEvent(new Event(SESSION_ENDED)); });
    expect(bar()).toBe(true); expect(request).not.toHaveBeenCalled();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("/api/auth/session", expect.anything()));
    await act(async () => { await Promise.resolve(); });
  }
  const signedIn = (user: object) => () => Response.json({ user, mode: "oidc" });
  const startAnew = vi.fn();
  function Shell() { return useSessionEnded({ membershipId: "m-1", role: "admin" }, startAnew) ? <SessionEnded /> : null; }
  afterEach(() => { startAnew.mockClear(); vi.stubGlobal("fetch", undefined); });

  it("is over once the same person is signed in again", async () => {
    await endThenFocus(signedIn({ membershipId: "m-1", role: "admin" }));
    await vi.waitFor(() => expect(bar()).toBe(false)); expect(startAnew).not.toHaveBeenCalled();
  });
  it("stays while the server refuses or fails", async () => {
    await endThenFocus(() => Response.json({ error: { message: "Sign in to continue." } }, { status: 401 }));
    expect(bar()).toBe(true); expect(startAnew).not.toHaveBeenCalled();
  });
  it.each([{ membershipId: "m-2", role: "admin" }, { membershipId: "m-1", role: "viewer" }])("starts the page anew for %o", async (user) => {
    await endThenFocus(signedIn(user));
    await vi.waitFor(() => expect(startAnew).toHaveBeenCalledOnce()); expect(bar()).toBe(true);
  });
});

describe("the shell", () => {
  it("lets the keyboard skip the navigation", async () => {
    await render(<button>First control</button>);
    const first = container.querySelector<HTMLButtonElement>("a, button")!;
    expect(first.textContent).toBe("Skip to the content");
    await act(async () => first.click());
    expect(document.activeElement).toBe(container.querySelector("main"));
  });
  it("counts only what waits for this person", async () => {
    inbox = [{ needsYou: true }, { needsYou: true }, { needsYou: false }];
    await render(null);
    expect(container.querySelector('nav[aria-label="Primary"] [aria-label="2 items need you"]')).toBeTruthy();
  });
  it("shows the version and no tenant", async () => {
    await render(null);
    expect(container.textContent).toContain("Version");
    expect(container.textContent).not.toMatch(/tenant|acme/i);
  });
  it("offers to sign in again on the same screen when the session ended", async () => {
    useTaskStore.setState({ error: "Could not read tasks." });
    await render("My unsent text");
    expect(container.querySelector("main [role=alert]")?.textContent).toContain("Your tasks may be out of date.");
    await act(async () => { window.dispatchEvent(new Event(SESSION_ENDED)); });
    const alerts = [...container.querySelectorAll("main [role=alert]")].map((element) => element.textContent);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("Your session ended.");
    expect(container.textContent).toContain("My unsent text");
    const link = [...container.querySelectorAll("a")].find((element) => element.textContent?.includes("Sign in again"))!;
    window.history.replaceState(null, "", "/approvals/abc?from=mail");
    link.addEventListener("click", (event) => event.preventDefault());
    await act(async () => link.click());
    expect(link.getAttribute("href")).toMatch(/\/api\/auth\/login\?returnTo=%2Fapprovals%2Fabc%3Ffrom%3Dmail$/);
  });
  it("encodes the address, so its own query stays part of it", () => {
    expect(signInAgainHref({ pathname: "/inbox", search: "?kind=approval&view=all" })).toBe("/api/auth/login?returnTo=%2Finbox%3Fkind%3Dapproval%26view%3Dall");
  });
});
