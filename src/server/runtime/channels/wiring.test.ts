import { lookup } from "node:dns/promises";
import { afterEach, expect, it, vi } from "vitest";
import { fakeSlack } from "../../adapters/slack/fake-slack.test.support";
import type { ChannelsAllowed } from "../../domain/channel-model";
import { channelAdapters } from "./wiring";

// No name is ever looked up, so nothing here can reach a real platform.
vi.mock("node:dns/promises", () => ({ lookup: vi.fn(async () => { throw new Error("ENOTFOUND"); }) }));
const ALLOWED: ChannelsAllowed = { webhook: false, slack: true, teams: false, emailHosts: [], testOrigin: null };
const signal = () => new AbortController().signal;
afterEach(() => { vi.mocked(lookup).mockClear(); });

it("talks to Slack at its own address", async () => {
  const fake = await fakeSlack();
  try {
    expect(await channelAdapters(ALLOWED).slack!.check(fake.channel, signal())).toEqual({ kind: "retry", code: "not_connected", mayHaveArrived: false });
    expect([vi.mocked(lookup).mock.calls.map(([host]) => host), fake.platform.calls()]).toEqual([["slack.com"], 0]);
  } finally { await fake.close(); }
});
it("talks to the stand-in of a test instead, and to nobody when Slack is not allowed", async () => {
  const fake = await fakeSlack();
  try {
    expect(await channelAdapters({ ...ALLOWED, testOrigin: fake.origin }).slack!.check(fake.channel, signal())).toMatchObject({ kind: "ok", config: { teamId: "T0ACME" } });
    expect([vi.mocked(lookup).mock.calls.length, channelAdapters({ ...ALLOWED, slack: false }).slack]).toEqual([0, undefined]);
  } finally { await fake.close(); }
});
