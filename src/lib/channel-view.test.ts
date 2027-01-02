import { describe, expect, it } from "vitest";
import type { ChannelKind, ChannelSettingsView } from "@/shared/channel-types";
import { channelErrorText, channelState } from "./channel-view";
import { formatDateTime } from "./format-time";

const NOW = Date.parse("2027-01-02T12:00:00Z"), before = (ms: number) => new Date(NOW - ms).toISOString();
const view = (kind: ChannelKind, over: Partial<ChannelSettingsView> = {}): ChannelSettingsView => ({ kind, id: "c", allowed: true, state: "on", source: "database", config: kind === "slack" ? { teamName: "Acme" } : kind === "email" ? { host: "smtp.example.com" } : { url: "https://hooks.example.com/a/b" },
  receivesAt: null, hasSecret: true, problem: null, savedAt: before(5000), stateSince: before(5000), heardAt: before(180_000), checkedAt: null, connection: null, linked: 14, waiting: 0, notSent: 0, openCards: 0, version: 1, emailHosts: [], ...over });
const say = (kind: ChannelKind, over: Partial<ChannelSettingsView> = {}, unattended = false) => channelState(view(kind, over), { now: NOW, unattended }).text;

describe("what a channel page says", () => {
  it("names a channel that works, and when it was last heard", () => {
    expect(say("slack")).toBe("On. Acme, 14 people linked. Last heard from Slack 3m ago.");
    expect([say("email", { linked: 1 }), say("webhook"), say("slack", { config: {}, linked: 0 })]).toEqual(["On. smtp.example.com, 1 person linked.", "On. hooks.example.com", "On. 0 people linked. Last heard from Slack 3m ago."]);
    expect(say("slack", { config: { teamName: "שלום" } }), "a name that is written from right to left").toContain("\u2068שלום\u2069, 14 people");
  });
  it("says why cards have no buttons although the channel is on", () => {
    expect(say("slack", { heardAt: null })).toBe("On, but Slack has not reached Taskbay yet. Cards have no buttons.");
    expect(say("slack", { connection: { since: null } })).toBe("On, but not connected to Slack right now. Cards arrive, and presses do not.");
    expect(say("slack", { connection: { since: before(1) } })).toMatch(/^On\. Acme/);
  });
  it("says what is left to do before it works", () => {
    expect([channelState(view("slack", { state: "not_set_up" })), channelState(view("slack", { state: "off", hasSecret: false })), channelState(view("slack", { state: "off" }))])
      .toMatchObject([{ text: "Not set up.", next: "Set up" }, { text: "Setup not finished.", next: "Continue" }, { text: "Off." }]);
  });
  it("tells a check that runs from one without an answer and from one that nobody does", () => {
    expect(say("slack", { state: "checking" })).toBe("Checking…");
    expect(say("slack", { state: "checking", stateSince: before(61_000) })).toBe("Slack does not answer. Taskbay tries again every minute.");
    expect(say("email", { state: "checking", checkedAt: before(1000), problem: "not_connected" })).toBe("The mail server cannot be reached. Taskbay tries again every minute.");
    // What was wrong before somebody asked for another check is not the answer to it.
    expect(say("slack", { state: "checking", checkedAt: before(60_000), problem: "login_refused" })).toBe("Checking…");
    expect(say("slack", { state: "checking", stateSince: before(61_000), checkedAt: before(90_000), problem: "login_refused" })).toBe("Slack does not answer. Taskbay tries again every minute.");
    for (const state of ["checking", "on", "closing", "broken"] as const) expect(say("slack", { state }, true)).toBe("No worker has picked this up. Check that one is running, and that A2A_CHANNELS is set for it too.");
  });
  it("says what is wrong, what waits for it, and that it works again", () => {
    expect(say("slack", { state: "waiting", waiting: 6 })).toBe("Slack does not answer. 6 messages are waiting.");
    expect(say("slack", { state: "broken", problem: "login_refused", waiting: 1 })).toBe("Stopped. Slack no longer accepts the token. 1 message is waiting.");
    expect(say("slack", { problem: "login_refused" })).toBe(`On again since ${formatDateTime(before(5000))}. The next message shows whether it works.`);
    expect([say("slack", { state: "closing", waiting: 9 }), say("slack", { state: "closing" })]).toEqual(["Turning off, updating 9 cards.", "Turning off…"]);
  });
  it("says when the operator closed it, and what that leaves behind", () => {
    expect(say("slack", { allowed: false, openCards: 9 })).toBe("No longer allowed on this installation. 9 cards in Slack still show buttons that do nothing.");
    expect([say("email", { allowed: false }), say("slack", { allowed: false, state: "off" })]).toEqual(["No longer allowed on this installation.", "Off."]);
  });
  it("names a webhook that the operator set", () => {
    const environment = (state: "on" | "off" | "broken", config = {}) => say("webhook", { source: "environment", state, config });
    expect([environment("on", { host: "hooks.example.com" }), environment("off"), environment("broken")]).toEqual(["On, set by environment variables. hooks.example.com", "Environment variables set it up for another organization.",
      "Environment variables set it up, but they cannot be used. The log of the server says why."]);
  });
});

it("calls a field what the form calls it", () => {
  expect(channelErrorText("botToken: This starts with xoxb- and has no spaces.; publicOrigin: Enter an address such as https://taskbay.example.com, without a path.", "slack"))
    .toBe("Bot token: This starts with xoxb- and has no spaces.; Address Slack can reach: Enter an address such as https://taskbay.example.com, without a path.");
  expect(channelErrorText("domains.1: Enter a domain such as example.com, in lower case.", "email")).toBe("Allowed domains: Enter a domain such as example.com, in lower case.");
  expect(channelErrorText("Turn it off first.", "slack")).toBe("Turn it off first.");
});
