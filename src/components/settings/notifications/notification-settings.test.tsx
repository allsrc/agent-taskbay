// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@/components/session-context";
import type { MyChannelView, MyNotificationSettingsView } from "@/shared/channel-types";
import { NotificationSettings } from "./notification-settings";

vi.mock("@/hooks/use-media-query", () => ({ useIsDesktop: () => true }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const slack: MyChannelView = { kind: "slack", accountId: null, pendingId: null, state: "not_linked", label: null, pendingLabel: null, problem: null, notify: "needs_me", how: "code_from_us", domains: [], working: true };
const email: MyChannelView = { ...slack, kind: "email", domains: ["example.com"] };
const linked: Partial<MyChannelView> = { accountId: "a1", state: "linked", label: "Dana Lee" };
const waiting: Partial<MyChannelView> = { pendingId: "p1", pendingLabel: "Dana Lee", state: "code_sent" };

let container: HTMLDivElement, root: Root, view: MyNotificationSettingsView, sent: Array<[method: string, path: string, body: unknown]>, reads: number;
/** What the server answers to the next change: the state after it, or a refusal. */
let next: Partial<MyChannelView> | { quietHours: MyNotificationSettingsView["quietHours"] } | string | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  view = { anyAllowed: true, channels: [slack], quietHours: null }; sent = []; reads = 0; next = undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method || init.method === "GET") { reads++; return Response.json(view); }
    sent.push([init.method, url.replace("/api/notifications/", ""), init.body ? JSON.parse(String(init.body)) : undefined]);
    if (typeof next === "string") return Response.json({ error: { message: next } }, { status: 400 });
    if (next && "quietHours" in next) view = { ...view, quietHours: next.quietHours }; else if (next) view = { ...view, channels: [{ ...view.channels[0]!, ...next }, ...view.channels.slice(1)] };
    return Response.json(view);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const settled = () => act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); await new Promise((done) => setImmediate(done)); });
const show = async (over: Partial<MyChannelView> = {}, role = "operator") => {
  view = { ...view, channels: view.channels.map((channel, index) => index ? channel : { ...channel, ...over }) };
  await act(async () => root.render(<SessionProvider session={{ userId: "u", displayName: "Dana", role, development: false }}><NotificationSettings /></SessionProvider>));
  await settled();
};
const later = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); await settled(); };
const text = () => container.textContent ?? "";
const field = () => container.querySelector<HTMLInputElement>("input")!;
const button = (name: string) => [...document.body.querySelectorAll("button")].filter((each) => each.textContent === name).at(-1);
const press = async (name: string) => { await act(async () => button(name)!.click()); await settled(); };
const fill = (value: string, input = field()) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
const alerts = () => [...container.querySelectorAll("[role=alert]")].map((each) => each.textContent);

describe("linking an account", () => {
  it("takes one step at a time: an address, the code, done", async () => {
    await show();
    expect(text()).toContain("Email you use in Slack, or your member ID"); expect(button("Link")).toBeUndefined(); expect(text()).not.toContain("Quiet hours");
    expect(document.activeElement, "nothing takes the focus when the page opens").toBe(document.body);
    await fill("dana@example.com"); next = { pendingId: "p1", pendingLabel: "dana@example.com", state: "finding" };
    await press("Send code");
    expect(sent).toEqual([["POST", "links", { kind: "slack", typed: "dana@example.com" }]]);
    expect(text()).toContain("Looking for you in Slack…"); expect(container.querySelector("input")).toBeNull();

    // Nobody has to reload: the page looks for the worker's answer itself.
    view = { ...view, channels: [{ ...slack, ...waiting }] };
    await later(2000);
    expect(text()).toContain("Slack sent a code to Dana Lee. Type it here. It is valid for 15 minutes."); expect(container.querySelector("bdi")!.textContent).toBe("Dana Lee");
    expect(document.activeElement, "the next field").toBe(field()); expect([field().inputMode, field().autocomplete]).toEqual(["numeric", "one-time-code"]);
    await fill("1234 5678"); next = { ...linked, pendingId: null, pendingLabel: null };
    await press("Link");
    expect(sent.at(-1)).toEqual(["POST", "links/p1/confirm", { code: "1234 5678" }]);
    expect(text()).toContain("Linked as Dana Lee."); expect(document.activeElement!.textContent).toBe("Linked as Dana Lee."); expect(text()).toContain("Quiet hours");
  });

  it("says for an address only that a code is on its way, if it can receive mail", async () => {
    view = { ...view, channels: [email] };
    await show({ pendingId: "p1", pendingLabel: "dana@example.com", state: "finding" });
    expect(text()).toContain("If this address can receive mail, a code is on its way.");
    view = { ...view, channels: [{ ...email, ...waiting, pendingLabel: "dana@example.com" }] };
    await later(2000);
    expect(text()).toContain("If dana@example.com can receive mail, a code is on its way. Type it here."); expect(text()).not.toMatch(/sent|delivered/i);
  });

  it("keeps a wrong code in its field, and says what is wrong", async () => {
    await show(waiting);
    await fill("1111 2222"); next = "This code is not right. Check it and type it again.";
    await press("Link");
    expect([alerts(), field().value]).toEqual([["This code is not right. Check it and type it again."], "1111 2222"]);
  });

  it("goes back to the first step when somebody starts again", async () => {
    await show(waiting); next = slack;
    await press("Start again");
    expect(sent).toEqual([["DELETE", "links/p1", undefined]]); expect(button("Send code")).toBeDefined(); expect(document.activeElement).toBe(field());
  });

  it.each([
    ["slack", "nobody_found", "Nobody in this Slack workspace uses that address. Try your member ID (Slack, Profile, Copy member ID)."],
    ["slack", "not_a_member", "Only members of this workspace can link."],
    ["slack", "person_gone", "Slack cannot reach this account. Check the address or the name and start again."],
    ["slack", "too_many_codes", "Too many codes were sent to this account. Try again in an hour."],
    ["slack", "gave_up", "It could not be sent in time."],
    ["email", "wrong_domain", "Addresses must end in example.com."],
    ["email", "address_refused", "The mail server refused this address. Check it and start again."],
  ] as const)("asks for the address again, as it was typed, with the reason: %s, %s", async (kind, problem, sentence) => {
    view = { ...view, channels: [kind === "email" ? email : slack] };
    await show({ state: "problem", pendingId: "p1", pendingLabel: "dana@exmple.com", problem });
    expect([alerts(), field().value, field().getAttribute("aria-invalid")]).toEqual([[sentence], "dana@exmple.com", "true"]);
    expect(container.querySelector(`#${CSS.escape(field().getAttribute("aria-describedby")!)}`)!.textContent).toBe(sentence);
    expect(button("Send code")).toBeDefined();
  });

  it("offers nothing to do after too many attempts, or while the channel does not work", async () => {
    await show({ state: "locked" });
    expect(text()).toContain("Too many attempts. Try again tomorrow."); expect(container.querySelector("input, button")).toBeNull();
    view = { ...view, channels: [{ ...slack, working: false }] };
    await act(async () => { window.dispatchEvent(new Event("focus")); }); await settled();
    expect(text()).toContain("Slack does not work at the moment. You can link your account once it works again."); expect(container.querySelector("input, button")).toBeNull();
  });
});

describe("a linked account", () => {
  it("offers the three choices, and saves the one that is pressed", async () => {
    await show(linked);
    const choices = () => [...container.querySelectorAll("[role=radio]")].map((each) => [each.textContent, each.getAttribute("aria-checked")]);
    expect(choices()).toEqual([["What needs me", "true"], ["Everything", "false"], ["Nothing", "false"]]);
    next = { notify: "off" };
    await press("Nothing");
    expect(sent).toEqual([["PUT", "settings", { accountId: "a1", notify: "off" }]]); expect(choices()[2]).toEqual(["Nothing", "true"]);
    await press("Nothing");
    expect(sent.length, "the same again changes nothing").toBe(1);
  });

  it("asks before it unlinks, and says what that means", async () => {
    await show(linked); next = slack;
    await press("Unlink");
    expect(sent).toEqual([]); expect(document.body.textContent).toContain("You get nothing more in Slack, and what is there loses its buttons.");
    await press("Unlink");
    expect(sent).toEqual([["DELETE", "links/a1", undefined]]); expect(button("Send code")).toBeDefined();
  });

  it("says that a test is on its way, and shows by itself when it could not be delivered", async () => {
    view = { ...view, channels: [email] };
    await show({ ...linked, label: "dana@example.com" });
    await press("Send me a test");
    expect(sent).toEqual([["POST", "links/a1/test", undefined]]); expect(text()).toContain("A test is on its way.");
    view = { ...view, channels: [{ ...email, ...linked, state: "problem", problem: "address_refused" }] };
    await later(2000);
    expect(text()).toContain("The mail server refused this address. Choose “Send me a test” to try again.");
    const before = reads;
    await later(28_000); await later(60_000);
    expect(reads - before, "after half a minute nothing more is asked").toBeLessThanOrEqual(15);
  });

  it("stays and can be removed while its channel does not work", async () => {
    await show({ ...linked, working: false });
    expect(text()).toContain("Slack does not work at the moment. Nothing is sent until it works again."); expect([button("Send me a test"), Boolean(button("Unlink"))]).toEqual([undefined, true]);
  });

  it("stays beside another one that waits for its code", async () => {
    await show({ ...linked, ...waiting, pendingLabel: "Dana L." });
    expect(text()).toContain("Linked as Dana Lee."); expect(text()).toContain("Slack sent a code to Dana L.");
  });
});

describe("quiet hours", () => {
  it("start with a night in the time zone of the browser, and are saved when they are changed", async () => {
    await show(linked);
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, night = { from: "22:00", to: "07:00", timeZone };
    next = { quietHours: night };
    await act(async () => container.querySelector<HTMLElement>("[role=switch]")!.click()); await settled();
    expect(sent).toEqual([["PUT", "settings", { quietHours: night }]]);
    expect([container.querySelector<HTMLInputElement>("#quiet-from")!.value, container.querySelector<HTMLInputElement>("#quiet-to")!.value, container.querySelector<HTMLSelectElement>("#quiet-zone")!.value, button("Save")]).toEqual(["22:00", "07:00", timeZone, undefined]);
    await fill("21:30", container.querySelector<HTMLInputElement>("#quiet-from")!); next = { quietHours: { ...night, from: "21:30" } };
    await press("Save");
    expect(sent.at(-1)).toEqual(["PUT", "settings", { quietHours: { ...night, from: "21:30" } }]); expect(button("Save")).toBeUndefined();
    next = { quietHours: null };
    await act(async () => container.querySelector<HTMLElement>("[role=switch]")!.click()); await settled();
    expect(sent.at(-1)).toEqual(["PUT", "settings", { quietHours: null }]); expect(container.querySelector("#quiet-from")).toBeNull();
  });
});

describe("without a channel", () => {
  it("is not there at all when the operator allows none, and asks no more", async () => {
    view = { anyAllowed: false, channels: [], quietHours: null };
    await show();
    await later(60_000); await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect([container.innerHTML, reads]).toEqual(["", 1]);
  });
  it("says who can add one, and leads an administrator there", async () => {
    view = { ...view, channels: [] };
    await show();
    expect(text()).toContain("No other channel is connected. An administrator can add one."); expect(container.querySelector("a")).toBeNull();
    await show({}, "admin");
    expect(container.querySelector("a")!.getAttribute("href")).toBe("/admin/channels");
  });
  it("says when it could not be read, and tries again", async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: { message: "Something went wrong on the server. Try again." } }, { status: 500 }));
    await show();
    expect(text()).toContain("Something went wrong on the server. Try again.");
    await press("Try again");
    expect(text()).toContain("Email you use in Slack");
  });
});
