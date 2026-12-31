import { describe, expect, it } from "vitest";
import type { ChannelKind } from "../../../domain/channel-model";
import { missingSecrets, parseChannelInput } from "./channel-config";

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
  it("leaves a secret alone when its field is empty", () => { expect(parse("slack", {}, { botToken: "", signingSecret: signing }).secret).toEqual({ signingSecret: signing }); });
  it.each<[string, ChannelKind, unknown, unknown?]>([
    ["what only the check may find", "slack", { teamId: "T1" }], ["a user token", "slack", {}, { botToken: "xoxp-1-abc" }], ["a short signing secret", "slack", {}, { signingSecret: "short" }],
    ["an address with a path", "slack", { publicOrigin: "https://example.com/hooks" }], ["an address without HTTPS", "slack", { publicOrigin: "http://example.com" }], ["another way in", "slack", { receive: "pigeon" }],
    ["a mail server the operator did not name", "email", { ...email, host: "10.0.0.1" }], ["another port", "email", { ...email, port: 25 }], ["no domain", "email", { ...email, domains: [] }],
    ["a sender name with a line break", "email", { ...email, fromName: "Taskbay\r\nBcc: a@b.c" }], ["a webhook that is no web address", "webhook", { url: "file:///etc/passwd" }], ["a short key", "webhook", { url: "https://a.test" }, { key: "x" }],
    ["an ID that is none", "teams", { tenantId: "common", appId: "x" }],
  ])("refuses %s", (_what, kind, config, secret) => { expect(() => parse(kind, config, secret)).toThrow(expect.objectContaining({ status: 400 }) as Error); });
  it("names the field and never repeats what was typed", () => {
    expect(() => parse("slack", {}, { botToken: "a secret in the wrong field" })).toThrow("botToken: This starts with xoxb- and has no spaces.");
  });
  it("knows which secrets are missing", () => {
    expect(missingSecrets("slack", { receive: "address" }, { botToken: bot })).toEqual(["signingSecret"]);
    expect(missingSecrets("slack", { receive: "connection" }, { botToken: bot, signingSecret: signing })).toEqual(["appToken"]);
    expect([missingSecrets("email", { user: null }, {}), missingSecrets("email", { user: "u" }, {}), missingSecrets("slack", {}, { botToken: "", signingSecret: signing })]).toEqual([[], ["password"], ["botToken"]]);
  });
});
