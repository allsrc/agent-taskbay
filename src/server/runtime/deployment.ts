import {
  assertEntitled,
  parseTenancyMode,
  UNENFORCED_ENTITLEMENTS,
  type DeploymentProfile,
  type LicensedFeature,
} from "../domain/deployment";

/**
 * Reads the deployment profile from the environment. Throws DeploymentConfigurationError for a value this version cannot
 * run with, so a misconfigured deployment stops at start instead of serving with the wrong shape.
 */
export function loadDeploymentProfile(environment: Readonly<Record<string, string | undefined>> = process.env): DeploymentProfile {
  return { tenancy: parseTenancyMode(environment.A2A_TENANCY), entitlements: UNENFORCED_ENTITLEMENTS };
}

/** Throws FeatureNotLicensedError (403) when this deployment may not use `feature`. Never throws while licensing is not enforced. */
export function requireFeature(feature: LicensedFeature, profile: DeploymentProfile = loadDeploymentProfile()): void {
  assertEntitled(profile.entitlements, feature);
}
