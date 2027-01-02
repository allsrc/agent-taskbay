import { describe, expect, it } from "vitest";
import { ago, formatDate, formatDateTime, relativeTime } from "./format-time";

describe("dates on screen", () => {
  it("shows the reader's own day, not the day in UTC", () => {
    const local = new Date(2026, 11, 31, 0, 30);
    expect(formatDate(local.toISOString())).toBe(local.toLocaleDateString(undefined, { dateStyle: "medium" }));
    expect(formatDate(local.toISOString())).toContain("31");
  });
  it("puts the date before the time", () => {
    const local = new Date(2026, 2, 9, 14, 5);
    expect(formatDateTime(local.toISOString())).toBe(local.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }));
    expect(formatDateTime(local.toISOString())).toContain(formatDate(local.toISOString()));
  });
  it("says how long ago", () => {
    const now = Date.parse("2026-01-10T00:00:00Z");
    expect(["2026-01-09T23:59:50Z", "2026-01-09T23:55:00Z", "2026-01-09T21:00:00Z", "2026-01-08T00:00:00Z", "2026-01-11T00:00:00Z"].map((iso) => relativeTime(iso, now)))
      .toEqual(["now", "5m", "3h", "2d", "now"]);
  });
  it("says it so that it reads well inside a sentence", () => {
    const now = Date.parse("2026-01-10T00:00:00Z");
    expect(["2026-01-09T23:59:50Z", "2026-01-09T23:55:00Z", "soon"].map((iso) => ago(iso, now))).toEqual(["just now", "5m ago", "at an unknown time"]);
  });
  it("never throws or prints NaN for a date it cannot read", () => {
    expect([formatDate("soon"), formatDateTime(""), relativeTime("soon")]).toEqual(["unknown", "unknown", "unknown"]);
  });
});
