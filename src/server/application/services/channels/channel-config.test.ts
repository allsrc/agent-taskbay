import { describe, expect, it } from "vitest";
import type { ChannelKind, Json } from "../../../domain/channel-model";
import { channelAllowed, missingSecrets, parseChannelInput } from "./channel-config";

const allowed = { webhook: true, slack: true, teams: true, emailHosts: ["smtp.example.com"], testOrigin: null };
const parse = (kind: ChannelKind, config: unknown, secret?: unknown) => parseChannelInput(kind, { config, secret }, allowed);
const bot = "xoxb-1-abc", signing = "a".repeat(32), email = { host: "smtp.example.com", port: 587, from: "taskbay@example.com", fromName: "Taskbay", domains: ["example.com"] };

describe("the settings of a channel", () => {
  it("takes what each kind needs and nothing else", () => {
    expect(parse("slack", {}, { botToken: bot, signingSecret: signing })).toEqual({ config: { receive: "address" }, secret: { botToken: bot, signingSecret: signing } });
    expect(parse("slack", { publicOrigin: "https://hooks.example.com", receive: "connection" }, { botToken: bot, appToken: "xapp-1-x" }).config).toEqual({ publicOrigin: "https://hooks.example.com", receive: "connection" });
    expect(parse("email", email)).toEqual({ config: { ...email, user: null }, secret: {} });
    expect(parse("webhook", { url: "https://hooks.example.com/x" }, { key: "k".repeat(32) }).secret).toEqual({ key: "k".repeat(32) });
    expect(parse("teams", { tenantId: "0F8FAD5B-D9CB-469F-A165-70867728950E", appId: "0f8fad5b-d9cb-469f-a165-70867728950e" }).config.tenantId).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
  });
  it("takes back what a form was given: what the check found is left out, and so is an optional field that is empty", () => {
    const stored = { receive: "connection", teamId: "T1", teamName: "Acme", appId: "A1", botUserId: "U1", extraScopes: "im:history" };
    expect(parse("slack", { ...stored, publicOrigin: "https://hooks.example.com" }).config).toEqual({ receive: "connection", publicOrigin: "https://hooks.example.com" });
    for (const empty of ["", null, undefined]) expect([parse("slack", { publicOrigin: empty, receive: empty }).config, parse("email", { ...email, user: empty }).config.user]).toEqual([{ receive: "address" }, null]);
    expect(parse("teams", { tenantId: "0f8fad5b-d9cb-469f-a165-70867728950e", appId: "0f8fad5b-d9cb-469f-a165-70867728950e", publicOrigin: "", teamsAppId: "x" }).config).toEqual({ tenantId: "0f8fad5b-d9cb-469f-a165-70867728950e", appId: "0f8fad5b-d9cb-469f-a165-70867728950e" });
  });
  it("leaves a secret alone when its field is empty", () => { expect(parse("slack", {}, { botToken: "", signingSecret: signing }).secret).toEqual({ signingSecret: signing }); });
  it.each<[string, ChannelKind, unknown, unknown?]>([
    ["a name that nobody knows", "slack", { teamId: "T1", colour: "red" }], ["a name that only another kind has", "email", { ...email, teamId: "T1" }], ["an empty field that is needed", "email", { ...email, from: "" }], ["a user token", "slack", {}, { botToken: "xoxp-1-abc" }], ["a short signing secret", "slack", {}, { signingSecret: "short" }],
    ["an address with a path", "slack", { publicOrigin: "https://example.com/hooks" }], ["an address without HTTPS", "slack", { publicOrigin: "http://example.com" }], ["another way in", "slack", { receive: "pigeon" }],
    ["a mail server the operator did not name", "email", { ...email, host: "10.0.0.1" }], ["another port", "email", { ...email, port: 25 }], ["no domain", "email", { ...email, domains: [] }],
    ["a sender name with a line break", "email", { ...email, fromName: "Taskbay\r\nBcc: a@b.c" }], ["a webhook that is no web address", "webhook", { url: "file:///etc/passwd" }], ["a webhook that is no address at all", "webhook", { url: "hooks" }], ["a webhook with a user name", "webhook", { url: "https://user@a.test/x" }],
    ["a webhook with a password", "webhook", { url: "https://:pass@a.test/x" }], ["a webhook with a token in its address", "webhook", { url: "https://a.test/x?token=abc" }], ["a webhook with a fragment", "webhook", { url: "https://a.test/x#abc" }], ["a short key", "webhook", { url: "https://a.test" }, { key: "x" }],
    ["an ID that is none", "teams", { tenantId: "common", appId: "x" }],
  ])("refuses %s", (_what, kind, config, secret) => { expect(() => parse(kind, config, secret)).toThrow(expect.objectContaining({ status: 400 }) as Error); });
  it("names the field and never repeats what was typed", () => {
    expect(() => parse("slack", {}, { botToken: "a secret in the wrong field" })).toThrow("botToken: This starts with xoxb- and has no spaces.");
  });
  it("stops a stored channel whose own settings are not allowed any more, also while others of its kind are", () => {
    const now = (kind: ChannelKind, config: Json, over = {}) => channelAllowed({ ...allowed, ...over }, { kind, config });
    expect([now("email", email), now("email", email, { emailHosts: ["smtp.example.com", "other"] }), now("email", email, { emailHosts: ["other"] }), now("email", email, { emailHosts: [] })]).toEqual([true, true, false, false]);
    expect([now("email", { ...email, port: 25 }), now("slack", { receive: "pigeon", teamId: "T1" }), now("webhook", { url: "https://a.test/x?token=abc" }), now("webhook", { url: "hooks" })]).toEqual([false, false, false, false]);
    expect([now("slack", { receive: "address", teamId: "T1", later: 1 }), now("slack", {}, { slack: false }), now("webhook", { url: "https://a.test/x" }), now("webhook", { url: "https://a.test/x" }, { webhook: false })]).toEqual([true, false, true, false]);
  });
  it("knows which secrets are missing", () => {
    expect(missingSecrets("slack", { receive: "address" }, { botToken: bot })).toEqual(["signingSecret"]);
    expect(missingSecrets("slack", { receive: "connection" }, { botToken: bot, signingSecret: signing })).toEqual(["appToken"]);
    expect([missingSecrets("email", { user: null }, {}), missingSecrets("email", { user: "u" }, {}), missingSecrets("slack", {}, { botToken: "", signingSecret: signing })]).toEqual([[], ["password"], ["botToken"]]);
  });
});
