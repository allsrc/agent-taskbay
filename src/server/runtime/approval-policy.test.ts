import { describe, expect, it } from "vitest";
import { developmentSignIn, selfReviewAllowed } from "./approval-policy";

describe("whether people may approve work they had a part in", () => {
  it.each([
    ["development sign-in", { A2A_AUTH_MODE: "development", NODE_ENV: "production" }, true],
    ["a development server without settings", { NODE_ENV: "development" }, true],
    ["a real provider", { A2A_AUTH_MODE: "oidc", NODE_ENV: "development" }, false],
    ["a production server or worker without sign-in settings", { NODE_ENV: "production" }, false],
    ["an empty setting", { A2A_APPROVAL_SELF_REVIEW: "", A2A_AUTH_MODE: "", NODE_ENV: "production" }, false],
    ["allow, with a real provider", { A2A_APPROVAL_SELF_REVIEW: "allow", A2A_AUTH_MODE: "oidc" }, true],
    ["deny, with development sign-in", { A2A_APPROVAL_SELF_REVIEW: "deny", A2A_AUTH_MODE: "development" }, false],
  ])("%s", (_name, environment, allowed) => { expect(selfReviewAllowed(environment)).toBe(allowed); });
  it("knows development sign-in whatever the installation says about own work", () => {
    expect([developmentSignIn({ A2A_AUTH_MODE: "development", A2A_APPROVAL_SELF_REVIEW: "deny", NODE_ENV: "production" }), developmentSignIn({ NODE_ENV: "development" }),
      developmentSignIn({ A2A_AUTH_MODE: "oidc", A2A_APPROVAL_SELF_REVIEW: "allow" }), developmentSignIn({ NODE_ENV: "production" })]).toEqual([true, true, false, false]);
  });
  it("stops on any other value", () => {
    for (const value of ["yes", "true", "Allow", " deny"]) expect(() => selfReviewAllowed({ A2A_APPROVAL_SELF_REVIEW: value })).toThrow("A2A_APPROVAL_SELF_REVIEW must be allow or deny.");
  });
});
