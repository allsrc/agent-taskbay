// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseChannelInput } from "@/server/application/services/channels/channel-config";
import type { ChannelSettingsView } from "@/shared/channel-types";
import { CHANNEL_FORMS, type ChannelFormProps } from "./forms";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const HOSTS = ["smtp.example.com", "smtp.office365.com"];
const nothing: ChannelSettingsView = { kind: "email", id: null, allowed: true, state: "not_set_up", source: "database", config: {}, receivesAt: null, hasSecret: false, problem: null, savedAt: null, stateSince: null, heardAt: null, checkedAt: null,
  connection: null, linked: 0, waiting: 0, notSent: 0, openCards: 0, version: null, emailHosts: HOSTS };
const stored: ChannelSettingsView = { ...nothing, id: "c", version: 3, state: "on", hasSecret: true, config: { host: HOSTS[0], port: 465, user: "taskbay", from: "taskbay@example.com", fromName: "Approvals", domains: ["example.com", "example.org"] } };

let container: HTMLDivElement, root: Root, saved: Parameters<ChannelFormProps["save"]>[0][], fails: boolean;
beforeEach(() => { container = document.createElement("div"); document.body.append(container); root = createRoot(container); saved = []; fails = false; });
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); });

const show = (settings: ChannelSettingsView, saving = false) => { const Form = CHANNEL_FORMS.email!; return act(async () => root.render(<Form settings={settings} saving={saving} save={async (input) => { saved.push(input); if (fails) throw new Error("Somebody else saved first."); }} />)); };
/** By the text of its label, as a person finds it. */
const field = (label: string) => { const found = [...container.querySelectorAll("label")].find((element) => element.textContent === label); return found ? container.querySelector<HTMLInputElement | HTMLSelectElement>(`#${found.htmlFor}`) : null; };
const help = (label: string) => container.querySelector(`#${field(label)!.getAttribute("aria-describedby")}`)?.textContent;
const fill = (label: string, value: string) => act(async () => { const element = field(label)!, type = element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(type.prototype, "value")!.set!.call(element, value); element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true })); });
/** As the button does it: a field that is missing or wrong stops it. */
const submit = () => act(async () => { container.querySelector<HTMLButtonElement>("button[type=submit]")!.click(); });

describe("the email form", () => {
  it("sends what was typed, in the form that the server takes", async () => {
    await show(nothing);
    await fill("User name (optional)", " taskbay "); await fill("Password", "a password"); await fill("Sender address", "taskbay@Example.com");
    expect(field("Allowed domains")!.value, "the domain of the sender").toBe("example.com");
    await submit();
    expect(saved).toEqual([{ config: { host: "smtp.example.com", port: 587, user: "taskbay", from: "taskbay@Example.com", fromName: "Agent Taskbay", domains: ["example.com"] }, secret: { password: "a password" } }]);
    expect(parseChannelInput("email", saved[0]!, { webhook: false, slack: false, teams: false, emailHosts: HOSTS, testOrigin: null }).secret).toEqual({ password: "a password" });
    await fill("Allowed domains", "@example.com; Example.org,example.net "); await fill("Port", "465"); await fill("User name (optional)", "");
    await submit();
    expect(saved[1]).toEqual({ config: { host: "smtp.example.com", port: 465, user: "", from: "taskbay@Example.com", fromName: "Agent Taskbay", domains: ["example.com", "example.org", "example.net"] } });
    expect(parseChannelInput("email", saved[1]!, { webhook: false, slack: false, teams: false, emailHosts: HOSTS, testOrigin: null }).config).toMatchObject({ user: null });
  });
  it("sends nothing while something is missing, or while it is being saved", async () => {
    await show(nothing); await submit();
    await fill("Sender address", "taskbay@example.com"); await fill("User name (optional)", "taskbay"); await submit();
    expect(saved, "no password").toEqual([]);
    await act(async () => root.unmount()); root = createRoot(container); await show(stored, true); await submit();
    expect(saved, "while it is being saved").toEqual([]);
    await show(stored); await submit();
    expect(saved.length).toBe(1);
  });

  it("starts with the stored settings, and keeps the password that nobody can read", async () => {
    await show(stored);
    expect(["Mail server", "Port", "User name (optional)", "Password", "Sender name", "Sender address", "Allowed domains"].map((label) => field(label)!.value)).toEqual(["smtp.example.com", "465", "taskbay", "", "Approvals", "taskbay@example.com", "example.com, example.org"]);
    expect([field("Password")!.getAttribute("type"), help("Password")]).toEqual(["password", "Stored. Leave it empty to keep it."]);
    await fill("Sender name", "Taskbay"); await submit();
    expect(saved).toEqual([{ config: { ...stored.config, fromName: "Taskbay" } }]);
  });
  it.each([["Mail server", "smtp.office365.com"], ["Port", "587"], ["User name (optional)", "somebody"]])("asks for the password again when another %s would get it", async (label, value) => {
    await show(stored); await fill(label, value); await submit();
    expect([saved, help("Password")]).toEqual([[], "Type it again, because the server, the port or the user name changed."]);
    await fill("Password", "a password"); await submit();
    expect(saved).toMatchObject([{ secret: { password: "a password" } }]);
  });
  it("asks for the password of a setup that was not finished, as the first time", async () => {
    await show({ ...stored, state: "off", hasSecret: false }); await submit();
    expect([saved, help("Password")]).toEqual([[], "Stored encrypted, and never shown again."]);
  });
  it("asks for no password without a user name", async () => {
    await show(nothing);
    expect(field("Password")).toBeNull();
    await fill("Sender address", "taskbay@example.com"); await submit();
    expect(saved).toEqual([{ config: expect.objectContaining({ user: "" }) }]);
  });
  it("keeps what was typed when nothing was saved, and forgets the password when it was", async () => {
    await show(stored); await fill("Password", "a password");
    fails = true; await submit();
    expect([saved.length, field("Password")!.value]).toEqual([1, "a password"]);
    fails = false; await submit();
    expect([saved.length, field("Password")!.value]).toEqual([2, ""]);
  });

  it("offers a choice only where there is one, and no server that is not allowed any more", async () => {
    await show({ ...stored, emailHosts: ["smtp.example.net"] });
    expect([field("Mail server")!.tagName, field("Mail server")!.value, field("Mail server")!.hasAttribute("readonly")]).toEqual(["INPUT", "smtp.example.net", true]);
    expect(help("Password")).toContain("Type it again");
    await act(async () => root.unmount()); root = createRoot(container); await show(nothing);
    expect([...field("Mail server")!.querySelectorAll("option")].map((option) => option.value)).toEqual(HOSTS);
  });
  it("says that Microsoft takes the password login away, and what to do after the check", async () => {
    await show(nothing);
    expect(container.textContent).not.toMatch(/Microsoft|Accepted by the mail server/);
    await fill("Mail server", "smtp.office365.com");
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Microsoft starts to switch off password login here at the end of January 2027. Use a relay or High Volume Email.");
    await show({ ...stored, state: "on" });
    expect(container.textContent).toContain("“Accepted by the mail server” is the best that Taskbay can know."); expect(container.querySelector("a")?.getAttribute("href")).toBe("/settings");
  });
});
