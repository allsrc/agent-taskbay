import { entraTenant, OLDER_ENTRA_HOSTS } from "./provider";
import { identityProviderKind } from "../../../shared/identity-provider";

export class AuthenticationConfigurationError extends Error {
  readonly status = 503;
  /** `detail` names a setting and what it must be, never its value: it is written to the server log. */
  constructor(detail?: string) { super(`Authentication is not configured correctly.${detail ? ` ${detail}` : ""}`); }
}

export type ClientAuthentication = "client_secret_post" | "client_secret_basic";
export type AuthConfig = { mode: "development" } | {
  mode: "oidc";
  /** The provider's address without a final slash. People are stored under it. */
  issuer: string;
  /** The same address as it was configured. Discovery needs the exact form. */
  discoveryUrl: string;
  clientId: string; clientSecret: string; clientAuthentication: ClientAuthentication;
  origin: string; organizationSlug: string; flowKey: Buffer; sessionSeconds: number;
};

function wrong(detail: string): never { throw new AuthenticationConfigurationError(detail); }

function required(name: string, value?: string) { return value || wrong(`${name} is not set.`); }

function httpsUrl(name: string, value?: string) {
  const text = required(name, value);
  const url = URL.canParse(text) ? new URL(text) : undefined;
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) wrong(`${name} must be an https:// address without credentials, query or fragment.`);
  return url;
}

function issuerUrl(value?: string) {
  const url = httpsUrl("A2A_OIDC_ISSUER", value);
  const issuer = url.href.replace(/\/$/, "");
  const older = OLDER_ENTRA_HOSTS.includes(url.hostname);
  if (identityProviderKind(issuer) !== "entra" && !older) return { issuer, discoveryUrl: url.href };
  // `common` and the like accept any tenant, and the older forms name another issuer in their tokens.
  if (older || !entraTenant(issuer)) wrong(`A2A_OIDC_ISSUER must be https://${older ? "login.microsoftonline.com" : url.hostname}/<tenant ID>/v2.0 for Microsoft Entra ID, with the Directory (tenant) ID of one organization.`);
  return { issuer, discoveryUrl: issuer };
}

export function loadAuthConfig(env: Readonly<Record<string, string | undefined>> = process.env): AuthConfig {
  const mode = env.A2A_AUTH_MODE || (env.NODE_ENV === "production" ? "oidc" : "development");
  if (mode === "development") {
    if (env.NODE_ENV === "production" && env.A2A_ALLOW_DEVELOPMENT_AUTH !== "true") wrong("Development sign-in in a production build needs A2A_ALLOW_DEVELOPMENT_AUTH=true.");
    return { mode };
  }
  if (mode !== "oidc") wrong("A2A_AUTH_MODE must be oidc or development.");
  const origin = httpsUrl("A2A_AUTH_ORIGIN", env.A2A_AUTH_ORIGIN);
  if (origin.pathname !== "/") wrong("A2A_AUTH_ORIGIN must be an origin without a path.");
  const flowKey = required("A2A_AUTH_FLOW_KEY", env.A2A_AUTH_FLOW_KEY);
  if (!/^[0-9a-f]{64}$/i.test(flowKey)) wrong("A2A_AUTH_FLOW_KEY must be 64 hexadecimal characters.");
  const sessionSeconds = Number(env.A2A_AUTH_SESSION_SECONDS || 28800);
  if (!Number.isInteger(sessionSeconds) || sessionSeconds < 60 || sessionSeconds > 86400) wrong("A2A_AUTH_SESSION_SECONDS must be a whole number from 60 to 86400.");
  const clientAuthentication = env.A2A_OIDC_CLIENT_AUTH || "client_secret_post";
  if (clientAuthentication !== "client_secret_post" && clientAuthentication !== "client_secret_basic") wrong("A2A_OIDC_CLIENT_AUTH must be client_secret_post or client_secret_basic.");
  return { mode, ...issuerUrl(env.A2A_OIDC_ISSUER), origin: origin.origin,
    clientId: required("A2A_OIDC_CLIENT_ID", env.A2A_OIDC_CLIENT_ID), clientSecret: required("A2A_OIDC_CLIENT_SECRET", env.A2A_OIDC_CLIENT_SECRET), clientAuthentication,
    organizationSlug: required("A2A_AUTH_ORGANIZATION_SLUG", env.A2A_AUTH_ORGANIZATION_SLUG), flowKey: Buffer.from(flowKey, "hex"), sessionSeconds };
}
