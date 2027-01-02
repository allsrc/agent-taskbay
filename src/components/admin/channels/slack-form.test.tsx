// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChannelSettingsView } from "@/shared/channel-types";
import { slackManifest } from "@/shared/slack-app";
import { CHANNEL_FORMS, type ChannelFormProps } from "./forms";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const ADDRESS = "https://taskbay.example.com/api/webhooks/channels/1";
const nothing: ChannelSettingsView = { kind: "slack", id: null, allowed: true, state: "not_set_up", source: "database", config: {}, receivesAt: null, hasSecret: false, problem: null, savedAt: null, stateSince: null, heardAt: null, checkedAt: null, connection: null, linked: 0, waiting: 0, notSent: 0, openCards: 0, version: null, emailHosts: [] };
const created: ChannelSettingsView = { ...nothing, id: "1", version: 1, state: "off", receivesAt: ADDRESS };
const works: ChannelSettingsView = { ...created, hasSecret: true, state: "on" };
let container: HTMLDivElement, root: Root;
const save = vi.fn<ChannelFormProps["save"]>();
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); save.mockReset().mockResolvedValue(undefined); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

const Form = CHANNEL_FORMS.slack!;
const show = (settings: ChannelSettingsView, saving = false) => act(async () => root.render(<Form settings={settings} save={save} saving={saving} />));
const button = (name: string) => [...container.querySelectorAll("button")].find(({ textContent }) => textContent?.trim() === name);
const press = (name: string) => act(async () => button(name)!.click());
const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`);
const fill = (id: string, value: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(id), value); field(id)!.dispatchEvent(new Event("input", { bubbles: true })); });
const createLink = () => [...container.querySelectorAll("a")].find(({ textContent }) => textContent?.includes("Create the app in Slack"));
/** What the link hands to Slack. */
const handed = () => JSON.parse(new URL(createLink()!.href).searchParams.get("manifest_json")!) as ReturnType<typeof slackManifest>;
/** The steps with something to do or to read in them. */
const open = () => [...container.querySelectorAll("li")].flatMap((step, index) => step.querySelector("p, form, button, a") ? [index + 1] : []);

it("starts with the address, because the app needs the one that the first save gives it", async () => {
  await show(nothing);
  expect([open(), createLink(), field("slack-token")]).toEqual([[1], undefined, null]);
  await fill("slack-address", " https://slack.example.com/ ");
  await press("Continue");
  expect(save.mock.calls).toEqual([[{ config: { publicOrigin: "https://slack.example.com" } }]]);
});
it("saves an empty address as none, and never the one that is used instead", async () => {
  await show(nothing); await press("Continue");
  expect(save.mock.calls).toEqual([[{ config: { publicOrigin: "" } }]]);
  await show(created);
  expect(field("slack-address")!.value).toBe("");
  expect([container.textContent?.includes(ADDRESS), button("Save address")!.disabled]).toEqual([true, true]);
});

it("changes the address and leaves every other setting", async () => {
  await show({ ...works, config: { receive: "address", publicOrigin: "https://old.example.com", teamId: "T1" } });
  await press("Address and app settings");
  expect(field("slack-address")!.value).toBe("https://old.example.com");
  await fill("slack-address", "https://new.example.com"); await press("Save address");
  expect(save.mock.calls).toEqual([[{ config: { receive: "address", publicOrigin: "https://new.example.com", teamId: "T1" } }]]);
});

it("hands Slack the whole app, without a secret", async () => {
  await show(created);
  expect(open()).toEqual([1, 2, 3]);
  expect(createLink()!.href).toMatch(/^https:\/\/api\.slack\.com\/apps\?new_app=1&manifest_json=/);
  expect([createLink()!.target, createLink()!.rel]).toEqual(["_blank", "noreferrer"]);
  expect(handed()).toEqual({
    _metadata: { major_version: 1 }, display_information: { name: "Agent approvals", description: "Sends approval requests to the people who can decide them." },
    features: { app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: true }, bot_user: { display_name: "Agent approvals", always_online: false } },
    oauth_config: { scopes: { bot: ["chat:write", "im:write", "users:read", "users:read.email"] } },
    settings: { interactivity: { is_enabled: true, request_url: ADDRESS }, org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false },
  });
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  await press("Copy the settings");
  expect(writeText.mock.calls).toEqual([[JSON.stringify(slackManifest(ADDRESS), null, 2)]]);
});
it("says what does not work at an address that Slack never calls, and does not hand it over", async () => {
  await show({ ...created, receivesAt: "http://localhost:3002/api/webhooks/channels/1" });
  expect(container.querySelector("[role=alert]")?.textContent).toContain("nobody can decide in Slack");
  expect(handed().settings.interactivity).toEqual({ is_enabled: false });
});

it("sends both secrets once, and forgets them when they are stored", async () => {
  await show({ ...created, config: { receive: "address", publicOrigin: "https://slack.example.com" } });
  expect(["slack-token", "slack-signing"].map((id) => [field(id)!.type, field(id)!.required, field(id)!.autocomplete])).toEqual([["password", true, "off"], ["password", true, "off"]]);
  save.mockRejectedValueOnce(new Error("400"));
  await fill("slack-token", " xoxb-1 "); await fill("slack-signing", "signing");
  await press("Save and check");
  expect(field("slack-token")!.value, "nothing was saved").toBe(" xoxb-1 ");
  await press("Save and check");
  const sent = { config: { receive: "address", publicOrigin: "https://slack.example.com" }, secret: { botToken: "xoxb-1", signingSecret: "signing" } };
  expect([save.mock.calls, field("slack-token")!.value, field("slack-signing")!.value]).toEqual([[[sent], [sent]], "", ""]);
});
it("replaces one of them and leaves the other", async () => {
  await show(works);
  expect([open(), field("slack-token")]).toEqual([[1, 3, 4], null]);
  await press("Replace token or secret");
  expect(field("slack-token")!.required).toBe(false);
  await fill("slack-signing", "new one");
  await press("Save and check");
  expect(save.mock.calls).toEqual([[{ config: {}, secret: { botToken: "", signingSecret: "new one" } }]]);
  expect(field("slack-token"), "closed again").toBeNull();
});
it("asks for the values again only when a new token can help", async () => {
  for (const problem of ["login_refused", "secret_unreadable", "other_workspace", "permission_missing"] as const) {
    await show({ ...works, state: "broken", problem });
    expect([open(), field("slack-token")?.required], problem).toEqual([[1, 2, 3], false]);
  }
  for (const problem of ["posting_forbidden", "not_allowed"] as const) {
    await show({ ...works, state: "broken", problem });
    expect([open(), field("slack-token"), button("Replace token or secret")?.disabled], problem).toEqual([[1, 3], null, false]);
  }
  await show({ ...works, state: "checking", problem: "login_refused" });
  expect(field("slack-token"), "the new one is being checked").toBeNull();
});
it("names both things that may be missing, and says which one needs no new token", async () => {
  const text = () => container.querySelectorAll("li")[1]!.textContent;
  await show({ ...works, state: "broken", problem: "permission_missing" });
  expect(text()).toContain("Messages Tab"); expect(text()).toContain("keep the token"); expect(text()).toContain("OAuth & Permissions");
  await show({ ...works, state: "broken", problem: "login_refused" });
  expect(text()).not.toContain("Messages Tab");
});

it("opens the last steps one after the other", async () => {
  const text = (step: number) => container.querySelectorAll("li")[step - 1]!.textContent;
  await show({ ...works, state: "checking" }); expect(open()).toEqual([1, 3]);
  await show(works); expect([open(), text(4)]).toEqual([[1, 3, 4], expect.stringContaining("Slack sends you a code")]);
  await show({ ...works, linked: 1 }); expect([open(), text(5)]).toEqual([[1, 3, 4, 5], expect.stringContaining("Until then, cards have no buttons.")]);
  await show({ ...works, linked: 2, heardAt: "2027-01-02T10:00:00Z" }); expect([text(4), text(5)]).toEqual([expect.stringContaining("2 people have linked"), expect.stringContaining("Slack has reached this console")]);
});
it("asks for no press that cannot arrive", async () => {
  const step = () => container.querySelectorAll("li")[4]!;
  for (const receivesAt of ["http://localhost:3002/api/webhooks/channels/1", null]) {
    await show({ ...works, linked: 1, receivesAt });
    expect([open(), step().querySelector("[role=alert]")?.textContent, step().textContent?.includes("Confirm that this works")], String(receivesAt)).toEqual([[1, 3, 4, 5], expect.stringContaining("nobody can decide in Slack"), false]);
  }
  await show({ ...works, linked: 1 });
  expect([step().querySelector("[role=alert]"), step().textContent?.includes("Confirm that this works")]).toEqual([null, true]);
});
it("names every right that the app has too many, and the only way to lose one", async () => {
  await show({ ...works, config: { extraScopes: ["im:history", "files:read"] } });
  const text = container.querySelector("[role=alert]")!.textContent!, steps = ["OAuth & Permissions", "remove the app from the workspace", "install it again", "paste the new token"].map((part) => text.indexOf(part));
  expect([text.includes("im:history, files:read"), steps.includes(-1), steps]).toEqual([true, false, [...steps].sort((a, b) => a - b)]);
  await show({ ...works, config: { extraScopes: [] } });
  expect(container.querySelector("[role=alert]")).toBeNull();
});
it("lets nobody save twice at a time", async () => {
  await show(created, true);
  await fill("slack-address", "https://slack.example.com");
  expect([button("Save address")!.disabled, button("Save and check")!.disabled]).toEqual([true, true]);
});
