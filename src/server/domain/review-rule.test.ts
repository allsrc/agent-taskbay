import { describe, expect, it } from "vitest";
import type { BarReason as BrowserBarReason } from "../../shared/decision-types";
import { BAR_TEXT } from "../../shared/bar-text";
import { barReason, involvement, type BarReason } from "./review-rule";

// The browser and the server name the same parts.
const sameNames: [BarReason, BrowserBarReason] = ["starter" satisfies BrowserBarReason, "starter" satisfies BarReason];

const request = { requesterUserId: "opener", authorUserId: "writer" };
const contributors = [{ userId: "first", started: true }, { userId: "later", started: false }, { userId: "opener", started: true }];

describe("who had a part in the work", () => {
  it.each([["opener", "requester"], ["writer", "author"], ["first", "starter"], ["later", "sender"], ["nobody", null]])("%s: %s", (user, part) => {
    expect(involvement(user, request, contributors)).toBe(part);
  });
  it("knows nobody when the agent opened the request and nobody wrote to the task", () => {
    expect(involvement("nobody", { requesterUserId: null, authorUserId: null }, [])).toBeNull();
  });
});

describe("why that keeps them from deciding", () => {
  const parts: BarReason[] = ["requester", "author", "starter", "sender"];
  it("bars every part where nobody may review their own work", () => {
    for (const separationOfDuties of [true, false]) for (const part of parts) expect(barReason(part, { selfReview: false, separationOfDuties })).toBe(part);
    expect(barReason(null, { selfReview: false, separationOfDuties: true })).toBeNull();
  });
  it("bars only the requester, and only when the request asks for it, where self-review is allowed", () => {
    expect(parts.map((part) => barReason(part, { selfReview: true, separationOfDuties: true }))).toEqual(["requester", null, null, null]);
    expect(parts.map((part) => barReason(part, { selfReview: true, separationOfDuties: false }))).toEqual([null, null, null, null]);
  });
  it("has one text for each part", () => { expect(Object.keys(BAR_TEXT).sort()).toEqual([...parts].sort()); expect(sameNames).toHaveLength(2); });
});
