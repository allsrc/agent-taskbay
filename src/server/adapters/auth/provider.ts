import type { ProviderIdentity } from "../../application/ports/identity";
import { identityProviderKind } from "../../../shared/identity-provider";
import type { SignInReason } from "../../../shared/sign-in";

/** A sign-in that Taskbay refuses. The message is fixed text without personal data, so it may be logged. */
export class SignInRefusal extends Error {
  constructor(readonly reason: SignInReason, message: string) { super(message); }
}

/** The tenant that personal Microsoft accounts of anybody belong to: `consumers` under its real name. */
const PERSONAL_ACCOUNTS = "9188040d-6c67-4c5b-b112-36a304b66dad";

/** Hosts of Entra's older addresses. Their tokens name people differently, so they must not pass as some other provider. */
export const OLDER_ENTRA_HOSTS = ["sts.windows.net", "login.windows.net", "login.microsoft.com", "sts.chinacloudapi.cn", "login.chinacloudapi.cn"];

/** The tenant in `https://<host>/<tenant ID>/v2.0`, or undefined for every other form of an Entra address. */
export function entraTenant(issuer: string): string | undefined {
  const tenant = /^\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/v2\.0$/i.exec(new URL(issuer).pathname)?.[1].toLowerCase();
  return tenant === PERSONAL_ACCOUNTS ? undefined : tenant;
}

/** Makes the provider ask who is signing in, although its own session already knows. */
export const chooseAccountPrompt = (issuer: string) => identityProviderKind(issuer) === "other" ? "login" : "select_account";

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 255;

/** Who the verified ID token names. Provider roles, organization, email and tenant are not authority. */
export function providerIdentity(issuer: string, claims: Readonly<Record<string, unknown>> | undefined): ProviderIdentity {
  if (!isId(claims?.sub)) throw new SignInRefusal("provider", "The ID token has no usable subject.");
  if (identityProviderKind(issuer) !== "entra") return { issuer, subject: claims.sub };
  // Entra gives a person a different `sub` in every app and shows it nowhere. `oid` is the Object ID that administrators see.
  if (typeof claims.tid !== "string" || claims.tid.toLowerCase() !== entraTenant(issuer)) throw new SignInRefusal("configuration", "The ID token is from another Entra tenant than A2A_OIDC_ISSUER.");
  if (!isId(claims.oid)) throw new SignInRefusal("configuration", "The ID token from Entra has no Object ID (oid).");
  return { issuer, subject: claims.oid, formerSubject: claims.sub };
}
