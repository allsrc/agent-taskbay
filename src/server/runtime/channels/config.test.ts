import { describe, expect, it } from "vitest";
import { channelsAllowed, publicOrigin } from "./config";

const ready = { A2A_AUTH_ORIGIN: "https://taskbay.example.com", A2A_VAULT_KEYS: JSON.stringify({ k1: "ab".repeat(32) }), A2A_VAULT_ACTIVE_KEY: "k1" };
const none = { webhook: false, slack: false, teams: false, emailHosts: [], testOrigin: null };

describe("A2A_CHANNELS", () => {
  it("opens nothing and asks for nothing when it is unset", () => { for (const value of [undefined, "", " , "]) expect(channelsAllowed({ A2A_CHANNELS: value })).toEqual(none); });
  it("opens the kinds it names", () => {
    expect(channelsAllowed({ ...ready, A2A_CHANNELS: "slack, webhook,email:smtp.example.com,email:relay" })).toEqual({ ...none, slack: true, webhook: true, emailHosts: ["smtp.example.com", "relay"] });
  });
  it.each(["Slack", "slack;email", "teams", "email", "email:", "email:smtp.example.com:587", "email:https://smtp.example.com", "email:a b", "email:-x", "sms"])("stops the start on %j", (value) => {
    expect(() => channelsAllowed({ ...ready, A2A_CHANNELS: `webhook,${value}` })).toThrow(`A2A_CHANNELS cannot contain "${value}"`);
  });
  it.each<[string, Record<string, string | undefined>, string]>([
    ["no address", { A2A_AUTH_ORIGIN: undefined }, "needs A2A_AUTH_ORIGIN"], ["an address with a path", { A2A_AUTH_ORIGIN: "https://example.com/taskbay" }, "needs A2A_AUTH_ORIGIN"],
    ["no vault key", { A2A_VAULT_KEYS: undefined }, "needs A2A_VAULT_KEYS"], ["a broken key ring", { A2A_VAULT_KEYS: "{" }, "needs A2A_VAULT_KEYS"], ["no active key", { A2A_VAULT_ACTIVE_KEY: "k2" }, "needs A2A_VAULT_KEYS"],
  ])("stops the start with %s", (_what, over, message) => { expect(() => channelsAllowed({ ...ready, A2A_CHANNELS: "slack", ...over })).toThrow(message); });

  it("accepts a stand-in for the platforms only on one computer", () => {
    const local = { ...ready, A2A_CHANNELS: "slack", A2A_AUTH_ORIGIN: "http://127.0.0.1:3000", A2A_CHANNEL_TEST_ORIGIN: "http://localhost:4000" };
    expect(channelsAllowed(local).testOrigin).toBe("http://localhost:4000");
    for (const over of [{ A2A_CHANNEL_TEST_ORIGIN: "https://evil.example" }, { A2A_CHANNEL_TEST_ORIGIN: "http://localhost:4000/x" }, { A2A_AUTH_ORIGIN: "https://taskbay.example.com" }, { A2A_AUTH_ORIGIN: undefined }, { A2A_CHANNELS: undefined, A2A_AUTH_ORIGIN: "https://taskbay.example.com" }])
      expect(() => channelsAllowed({ ...local, ...over })).toThrow("A2A_CHANNEL_TEST_ORIGIN is for tests");
  });
  it("offers the address that agents call back as the one a platform can reach", () => {
    expect([publicOrigin(ready), publicOrigin({ ...ready, A2A_PUSH_CALLBACK_ORIGIN: "https://hooks.example.com" })]).toEqual(["https://taskbay.example.com", "https://hooks.example.com"]);
  });
});
