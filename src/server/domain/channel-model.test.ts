import { describe, expect, it } from "vitest";
import { afterQuietHours, kindAllowed, sharesText, signInTooOld, wants } from "./channel-model";

describe("channel rules", () => {
  const berlin = { from: "22:00", to: "07:00", timeZone: "Europe/Berlin" };
  it.each([
    ["over the change to summer time", "2027-03-27T23:30:00Z", "2027-03-28T05:00:00.000Z"],
    ["over the change to winter time", "2027-10-30T23:30:00Z", "2027-10-31T06:00:00.000Z"],
    ["outside quiet hours", "2027-01-10T12:00:00Z", "2027-01-10T12:00:00.000Z"],
    ["in the first minute", "2027-01-10T21:00:30Z", "2027-01-11T06:00:00.000Z"],
    ["in the minute they end", "2027-01-10T06:00:00Z", "2027-01-10T06:00:00.000Z"],
  ])("waits for the end of quiet hours, %s", (_when, at, sent) => { expect(afterQuietHours(berlin, new Date(at)).toISOString()).toBe(sent); });
  it("has no quiet hours without a setting, with an empty span or in a time zone it does not know", () => {
    const at = new Date("2027-01-10T23:30:00Z");
    for (const quiet of [null, { ...berlin, to: "22:00" }, { ...berlin, timeZone: "Mars/Base" }]) expect(afterQuietHours(quiet, at)).toEqual(at);
  });
  it("covers a span within one day", () => {
    expect(afterQuietHours({ from: "12:00", to: "13:00", timeZone: "UTC" }, new Date("2027-01-10T12:30:00Z")).toISOString()).toBe("2027-01-10T13:00:00.000Z");
  });

  it("sends what a person chose, and never what belongs in the app", () => {
    expect([wants("needs_me", "approval.unanswered"), wants("needs_me", "approval.not_sent"), wants("needs_me", "approval.not_received")]).toEqual([true, true, true]);
    expect([wants("needs_me", "approval.decided"), wants("all", "approval.decided"), wants("off", "approval.requested")]).toEqual([false, true, false]);
    for (const kind of ["approval.recorded", "channel.unreachable"] as const) expect(wants("all", kind)).toBe(false);
  });

  it("asks for a sign-in within 14 days, except with development sign-in", () => {
    const now = new Date("2027-01-15T12:00:00Z"), days = (count: number) => new Date(now.getTime() - count * 86_400_000);
    expect([signInTooOld(days(14), now), signInTooOld(days(15), now), signInTooOld(null, now), signInTooOld("development", now)]).toEqual([false, true, true, false]);
  });

  it("knows which kinds the operator opened, and that sharing starts with a choice", () => {
    const allowed = { webhook: false, slack: true, teams: false, emailHosts: ["smtp.example.com"], testOrigin: null };
    expect((["webhook", "slack", "teams", "email"] as const).map((kind) => kindAllowed(allowed, kind))).toEqual([false, true, false, true]);
    expect(kindAllowed({ ...allowed, emailHosts: [] }, "email")).toBe(false);
    expect((["never", "stated", "unstated"] as const).map(sharesText)).toEqual([false, true, true]);
  });
});
