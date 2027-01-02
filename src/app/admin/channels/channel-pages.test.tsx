// @vitest-environment jsdom
import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelKind, ChannelSettingsView, ChannelsPageView } from "@/shared/channel-types";
import OneChannelPage from "./[kind]/page";
import ChannelsPage from "./page";

vi.mock("@/components/navigation/screen-title", () => ({ ScreenTitle: () => null }));
vi.mock("@/hooks/use-media-query", () => ({ useIsDesktop: () => true }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Element.prototype.scrollIntoView = vi.fn();

const blank = (kind: ChannelKind, over: Partial<ChannelSettingsView> = {}): ChannelSettingsView => ({ kind, id: null, allowed: true, state: "not_set_up", source: "database", config: {}, receivesAt: null, hasSecret: false, problem: null, savedAt: null, stateSince: null,
  heardAt: null, checkedAt: null, connection: null, linked: 0, waiting: 0, notSent: 0, openCards: 0, version: null, emailHosts: [], ...over });
const stored = (kind: ChannelKind, over: Partial<ChannelSettingsView> = {}) => blank(kind, { id: "c", state: "on", hasSecret: true, version: 1, stateSince: new Date().toISOString(), config: kind === "webhook" ? { url: "https://hooks.example.com/a" } : {}, ...over });

let container: HTMLDivElement, root: Root, server: ChannelsPageView, sent: Array<[string, unknown]>, refusal: { status: number; message: string } | undefined;
/** What the next change does to the channel, as the server would. */
let answer: (path: string, body: unknown) => Partial<ChannelSettingsView>;
/** Holds the next read until it is called. */
let hold: Promise<void> | undefined;
const put = (kind: ChannelKind, over: Partial<ChannelSettingsView>) => { server = { ...server, channels: server.channels.map((channel) => channel.kind === kind ? { ...channel, ...over } : channel) }; };

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  sent = []; refusal = undefined; hold = undefined; answer = () => ({});
  server = { anyAllowed: true, unattended: [], largeAudiences: [], channels: [blank("slack", { allowed: false }), blank("teams", { allowed: false }), blank("email", { allowed: false }), blank("webhook")] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (url === "/api/notifications/channel") return Response.json({ configured: true, enabledForOrganization: true, host: "hooks.example.com", counts: { pending: 1, processing: 0, delivered: 5, failed: 2 }, lastFailure: { at: new Date().toISOString(), message: "Delivery failed after repeated attempts." } });
    if (url.endsWith("/not-sent")) return Response.json({ items: [{ id: "d", person: "Dana Lee", what: "Refund order 1234", errorCode: "message_refused", at: "2027-01-02T10:00:00Z" }] });
    if (method === "GET") { const now = server; await hold; return Response.json(now); }
    const body = init?.body ? JSON.parse(String(init.body)) as unknown : undefined;
    sent.push([`${method} ${url}`, body]);
    if (refusal) return Response.json({ error: { message: refusal.message } }, { status: refusal.status });
    const kind = url.split("/")[3] as ChannelKind; if (url.startsWith("/api/channels/")) put(kind, answer(url, body));
    return Response.json(server);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

const text = () => container.textContent ?? "";
const list = () => act(async () => root.render(<ChannelsPage />));
const open = async (kind: string) => { const params = Promise.resolve({ kind }); await act(async () => root.render(<Suspense><OneChannelPage params={params} /></Suspense>)); };
const button = (name: string) => [...document.body.querySelectorAll("button")].filter((element) => element.textContent?.trim() === name).at(-1);
const press = (name: string) => act(async () => { const found = button(name); if (!found) throw new Error(`No button "${name}"`); found.click(); });
const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`)!;
const fill = (id: string, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), value); field(id).dispatchEvent(new Event("input", { bubbles: true })); });
const look = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const KEY = "k".repeat(40);

describe("the list of channels", () => {
  it("names what can be set up, what is not finished, and what the operator could still allow", async () => {
    put("slack", stored("slack", { state: "off", hasSecret: false })); await list();
    const rows = [...container.querySelectorAll("ul[aria-label=Channels] li")].map((row) => [row.querySelector("a")!.getAttribute("href"), row.textContent]);
    expect(rows).toEqual([["/admin/channels/slack", "SlackSetup not finished.Continue"], ["/admin/channels/webhook", "WebhookNot set up.Set up"]]);
  });
  it("says only what could be added while the operator allows nothing", async () => {
    put("webhook", { allowed: false }); server = { ...server, anyAllowed: false }; await list();
    expect(container.querySelector("ul[aria-label=Channels]")).toBeNull();
    // Which others there are depends on the forms of this release.
    expect(text()).toMatch(/a webhook can be added to this installation\. How to$/i);
  });
  it("names agents that are announced in Taskbay only", async () => {
    server = { ...server, largeAudiences: [{ agentId: "a1", name: "Deployer", people: 40 }] }; await list();
    expect(text()).toContain("More than 25 people would get each message."); expect(container.querySelector("a[href='/agents/a1']")?.textContent).toBe("Deployer");
  });
  it("says when it cannot be read, and tries again", async () => {
    const real = globalThis.fetch; vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "Something went wrong on the server. Try again." } }, { status: 500 })));
    await list(); expect(container.querySelector("[role=alert]")?.textContent).toContain("Something went wrong");
    vi.stubGlobal("fetch", real); await press("Try again");
    expect(text()).toContain("Not set up."); expect(container.querySelector("[role=alert]")).toBeNull();
  });
});

describe("the page of a channel", () => {
  it("sets up a webhook, and keeps no key on the screen", async () => {
    await open("webhook"); expect(text()).not.toContain("Turn off");
    answer = () => stored("webhook");
    await fill("webhook-url", " https://hooks.example.com/a "); await fill("webhook-key", KEY); await press("Save and turn on");
    expect(sent).toEqual([["PUT /api/channels/webhook", { config: { url: "https://hooks.example.com/a" }, secret: { key: KEY }, version: null }]]);
    expect([field("webhook-key").value, field("webhook-key").required, field("webhook-url").value]).toEqual(["", false, "https://hooks.example.com/a"]);
    expect(text()).toContain("On. hooks.example.com"); expect(text()).toContain("Not sent (30 days)2"); expect(text()).toContain("Saved.");
    answer = () => ({ version: 2 }); await press("Save");
    expect(sent[1]).toEqual(["PUT /api/channels/webhook", { config: { url: "https://hooks.example.com/a" }, version: 1 }]);
    await fill("webhook-url", "https://hooks.example.com/b");
    expect([field("webhook-key").required, text().includes("Type it again, because the address changed.")]).toEqual([true, true]);
  });
  it("shows why nothing was saved, by the name of the field, and keeps what was typed", async () => {
    await open("webhook"); refusal = { status: 400, message: "url: This server may not send there." };
    await fill("webhook-url", "https://internal.example.com/"); await fill("webhook-key", KEY); await press("Save and turn on");
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Address: This server may not send there.");
    expect([field("webhook-url").value, field("webhook-key").value]).toEqual(["https://internal.example.com/", KEY]);
  });

  it("does not save over what somebody else saved since the form was opened", async () => {
    put("webhook", stored("webhook")); await open("webhook");
    await fill("webhook-key", KEY);
    put("webhook", { version: 2, config: { url: "https://hooks.example.com/theirs" } }); await look();
    expect(text()).toContain("Somebody else changed this channel");
    expect([field("webhook-url").value, field("webhook-key").value], "what one typed is still there").toEqual(["https://hooks.example.com/a", KEY]);
    refusal = { status: 409, message: "Somebody else changed this channel meanwhile. Nothing was saved." };
    await press("Save");
    expect(sent.at(-1), "with the version that was opened").toEqual(["PUT /api/channels/webhook", { config: { url: "https://hooks.example.com/a" }, secret: { key: KEY }, version: 1 }]);
    expect(text()).toContain("Nothing was saved.");
    await press("Show what is stored");
    expect([field("webhook-url").value, field("webhook-key").value, text().includes("Somebody else")]).toEqual(["https://hooks.example.com/theirs", "", false]);
    refusal = undefined; answer = () => ({ version: 3 }); await press("Save");
    expect(sent.at(-1)![1]).toMatchObject({ version: 2 });
  });
  it("does not take one's own turning off for somebody else's change, and notices theirs beside it", async () => {
    put("webhook", stored("webhook")); await open("webhook");
    answer = () => ({ state: "off", version: 2 }); await press("Turn off");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Turn off the webhook?"); await press("Turn off");
    expect([sent.at(-1)![0], text().includes("Somebody else"), text().includes("Off.")]).toEqual(["POST /api/channels/webhook/off", false, true]);
    // Somebody saves another address a moment before one turns it on again.
    put("webhook", { version: 3, config: { url: "https://hooks.example.com/theirs" } });
    answer = () => ({ state: "on", version: 4 }); await press("Turn on");
    expect(text()).toContain("Somebody else changed this channel");
  });
  it("does not put an older state back when a slow read ends after a change", async () => {
    put("webhook", stored("webhook")); await open("webhook");
    let release = () => {}; hold = new Promise((resolve) => { release = resolve; }); await look(); hold = undefined;
    answer = () => ({ state: "off", version: 2 }); await press("Turn off"); await press("Turn off");
    await act(async () => release());
    expect([text().includes("Off."), text().includes("Somebody else")]).toEqual([true, false]);
  });

  it("forgets a channel only after a question that says what goes with it", async () => {
    put("slack", stored("slack", { allowed: true, state: "off", linked: 14 })); await open("slack");
    await press("Forget this Slack app");
    expect(document.querySelector("[role=dialog]")?.textContent).toContain("Removes the token, the settings and the links of 14 people. People have to link again.");
    expect(sent).toEqual([]);
    answer = () => blank("slack", { version: 2 }); await press("Forget");
    expect(sent).toEqual([["DELETE /api/channels/slack", undefined]]); expect(text()).not.toContain("Forget this Slack app");
  });
  it("asks a worker to check, and says so", async () => {
    put("slack", stored("slack", { allowed: true, waiting: 3, receivesAt: "https://taskbay.example.com/api/webhooks/channels/c" })); await open("slack");
    await press("Check now");
    expect(sent).toEqual([["POST /api/channels/slack/check", undefined]]); expect(text()).toContain("A worker was asked to check."); expect(text()).not.toContain("Somebody else");
    expect(text()).toContain("https://taskbay.example.com/api/webhooks/channels/c"); expect(text()).toContain("Waiting3");
  });
  it("offers nothing that cannot be done while it is being turned off, and removal when it is not allowed any more", async () => {
    put("slack", stored("slack", { allowed: true, state: "closing", waiting: 2 })); await open("slack");
    expect([text().includes("Turning off, updating 2 cards."), button("Turn off"), button("Check now")]).toEqual([true, undefined, undefined]);
    put("slack", { allowed: false, state: "on", openCards: 1 }); await look();
    expect([text().includes("1 card in Slack still shows buttons that do nothing."), button("Check now"), button("Turn off") !== undefined]).toEqual([true, undefined, true]);
  });
  it("lists what was not sent, and why", async () => {
    put("slack", stored("slack", { allowed: true, notSent: 51 })); await open("slack");
    expect(container.querySelector("ul[aria-label='Not sent']")?.textContent).toContain("Dana Lee · Refund order 1234Slack refused this message."); expect(text()).toContain("The latest 1 of 51.");
  });
  it("only shows a webhook that the operator set, and can test it", async () => {
    put("webhook", stored("webhook", { source: "environment", id: null, version: null, config: { host: "hooks.example.com" } })); await open("webhook");
    expect([container.querySelector("form"), button("Turn off"), text().includes("On, set by environment variables. hooks.example.com")]).toEqual([null, undefined, true]);
    await press("Send test");
    expect([sent, text().includes("On its way.")]).toEqual([[["POST /api/notifications/test", undefined]], true]);
  });
  it("knows no other channel", async () => { await open("constructor"); expect(text()).toContain("There is no such channel"); });
});
