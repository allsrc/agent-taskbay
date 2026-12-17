import { describe, expect, it } from "vitest";
import {
  assertEntitled, DeploymentConfigurationError, FeatureNotLicensedError, isEntitled, LICENSED_FEATURE_IDS, parseTenancyMode,
  UNENFORCED_ENTITLEMENTS, type Entitlements,
} from "./deployment";
import { loadDeploymentProfile, requireFeature } from "../runtime/deployment";

describe("deployment tenancy", () => {
  it("defaults to one organization per deployment", () => {
    expect(parseTenancyMode(undefined)).toBe("single");
    expect(parseTenancyMode("  ")).toBe("single");
    expect(parseTenancyMode("single")).toBe("single");
    expect(loadDeploymentProfile({}).tenancy).toBe("single");
  });
  it("refuses multi-tenancy until it is built, and unknown values, at start", () => {
    expect(() => parseTenancyMode("multi")).toThrow("A2A_TENANCY=multi is not available in this version; use single.");
    expect(() => loadDeploymentProfile({ A2A_TENANCY: "shared" })).toThrow(DeploymentConfigurationError);
    expect(() => loadDeploymentProfile({ A2A_TENANCY: "shared" })).toThrow("A2A_TENANCY must be one of single, multi.");
  });
});

describe("licensed feature gate", () => {
  it("allows every feature while licensing is not enforced", () => {
    expect(UNENFORCED_ENTITLEMENTS.enforced).toBe(false);
    for (const feature of LICENSED_FEATURE_IDS) {
      expect(isEntitled(UNENFORCED_ENTITLEMENTS, feature)).toBe(true);
      expect(() => requireFeature(feature)).not.toThrow();
    }
  });
  it("allows only granted features once a license is enforced", () => {
    const licensed: Entitlements = { enforced: true, features: new Set(["scim"]) };
    expect(isEntitled(licensed, "scim")).toBe(true);
    expect(isEntitled(licensed, "sso-saml")).toBe(false);
    expect(() => assertEntitled(licensed, "scim")).not.toThrow();
    const error = (() => { try { assertEntitled(licensed, "sso-saml"); } catch (caught) { return caught; } })();
    expect(error).toBeInstanceOf(FeatureNotLicensedError);
    expect(error).toMatchObject({ status: 403, feature: "sso-saml", message: "This deployment's license does not include SAML single sign-on." });
    expect(() => requireFeature("sso-saml", { tenancy: "single", entitlements: licensed })).toThrow(FeatureNotLicensedError);
  });
});
