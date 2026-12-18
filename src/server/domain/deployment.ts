/**
 * How a deployment is shaped: how many organizations it serves (tenancy) and which features it may use (entitlements).
 * Both are fixed when the deployment starts, from its configuration, never changed by a request.
 * See docs/concepts/deployment-model.md.
 */

/**
 * `single`: one organization per deployment, the only mode built today. Every person belongs to the organization named by
 * `A2A_AUTH_ORGANIZATION_SLUG` (or `local` with development sign-in).
 * `multi`: one deployment serves several organizations. Reserved: every row and request already carries an organization,
 * but sign-in and per-organization settings are not built, so a deployment that asks for it refuses to start.
 */
export const TENANCY_MODES = ["single", "multi"] as const;
export type TenancyMode = (typeof TENANCY_MODES)[number];
export const DEFAULT_TENANCY_MODE: TenancyMode = "single";
export const AVAILABLE_TENANCY_MODES: readonly TenancyMode[] = ["single"];

/**
 * Features that a license may unlock in a later release. The catalog exists now so that each feature is gated from the day
 * it is built, with one check, instead of being retrofitted. Everything that is not listed here is community functionality
 * and is never gated.
 */
export const LICENSED_FEATURES = {
  "multi-tenancy": "Serve several organizations from one deployment",
  "sso-saml": "SAML single sign-on",
  "scim": "SCIM 2.0 user and group provisioning",
  "group-role-mapping": "Roles from identity-provider groups",
  "audit-streaming": "Audit export to a SIEM with a signed hash chain",
  "retention-policies": "Per-organization retention and purge",
  "customer-managed-keys": "Customer-managed KMS keys for the vault and storage",
  "support-access": "Time-boxed support access that the customer approves",
} as const;
export type LicensedFeature = keyof typeof LICENSED_FEATURES;
export const LICENSED_FEATURE_IDS = Object.keys(LICENSED_FEATURES) as LicensedFeature[];

/**
 * What this deployment may use. `enforced: false` means no license check runs, so every feature is available; that is the
 * only state today. A later license verifier returns `enforced: true` with the features its key grants.
 */
export type Entitlements = {
  readonly enforced: boolean;
  readonly features: ReadonlySet<LicensedFeature>;
};

export const UNENFORCED_ENTITLEMENTS: Entitlements = { enforced: false, features: new Set(LICENSED_FEATURE_IDS) };

export function isEntitled(entitlements: Entitlements, feature: LicensedFeature): boolean {
  return !entitlements.enforced || entitlements.features.has(feature);
}

export class FeatureNotLicensedError extends Error {
  readonly status = 403;
  constructor(readonly feature: LicensedFeature) {
    super(`This deployment's license does not include ${LICENSED_FEATURES[feature]}.`);
    this.name = "FeatureNotLicensedError";
  }
}

/** The one check a licensed feature makes before it runs. */
export function assertEntitled(entitlements: Entitlements, feature: LicensedFeature): void {
  if (!isEntitled(entitlements, feature)) throw new FeatureNotLicensedError(feature);
}

export type DeploymentProfile = {
  readonly tenancy: TenancyMode;
  readonly entitlements: Entitlements;
};

export class DeploymentConfigurationError extends Error {
  constructor(message: string) {
    super(`Invalid deployment configuration: ${message}`);
    this.name = "DeploymentConfigurationError";
  }
}

export function parseTenancyMode(value: string | undefined): TenancyMode {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_TENANCY_MODE;
  if (!(TENANCY_MODES as readonly string[]).includes(trimmed)) {
    throw new DeploymentConfigurationError(`A2A_TENANCY must be one of ${TENANCY_MODES.join(", ")}.`);
  }
  const mode = trimmed as TenancyMode;
  if (!AVAILABLE_TENANCY_MODES.includes(mode)) {
    throw new DeploymentConfigurationError(`A2A_TENANCY=${mode} is not available in this version; use single.`);
  }
  return mode;
}
