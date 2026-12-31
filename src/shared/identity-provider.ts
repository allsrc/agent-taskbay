/** Sign-in providers that need their own handling. They are recognized by address, so there is no setting for it. */
export type IdentityProviderKind = "entra" | "google" | "other";

/** Microsoft Entra ID: worldwide, US Government, and China operated by 21Vianet. */
const ENTRA_HOSTS = ["login.microsoftonline.com", "login.microsoftonline.us", "login.partner.microsoftonline.cn"];

export function identityProviderKind(issuer: string | null): IdentityProviderKind {
  const host = issuer && URL.canParse(issuer) ? new URL(issuer).hostname : "";
  return ENTRA_HOSTS.includes(host) ? "entra" : host === "accounts.google.com" ? "google" : "other";
}

/** What the provider calls the value that identifies a person, for labels and instructions. */
export const personIdName = (issuer: string | null): "Object ID" | "Subject" => identityProviderKind(issuer) === "entra" ? "Object ID" : "Subject";
