import * as oidc from "openid-client";
import { CompactEncrypt, compactDecrypt } from "jose";
import { createHash, randomBytes } from "node:crypto";
import type { SignInReason } from "../../../shared/sign-in";
import { AuthenticationConfigurationError, type AuthConfig } from "./config";
import { chooseAccountPrompt, providerIdentity, SignInRefusal } from "./provider";

type Config = Extract<AuthConfig, { mode: "oidc" }>;
export interface LoginFlow { state: string; nonce: string; verifier: string; returnTo: string }
export const opaqueToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");

export function safeReturnTo(value?: string | null) {
  // Restrict navigation to a relative app path; also reject encoded slash/backslash tricks. In the query they are ordinary text.
  if (!value?.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u0020]|%0[ad]/i.test(value) || /%2f|%5c/i.test(value.split(/[?#]/)[0])) return "/tasks";
  // As a browser reads it, and encoded: a header holds no other characters. Reading it can join slashes, as in `/.//host`.
  const { pathname, search, hash } = new URL(value, "https://console.invalid"), address = pathname + search + hash;
  // A page, never an endpoint: signing in must not end on raw JSON or start the next sign-in.
  return address.length > 2048 || address.startsWith("//") || /^\/(api|sign-in)(\/|$)/i.test(pathname) ? "/tasks" : address;
}

/** Only encrypted nonce/PKCE material enters the database. The cookie is opaque. */
export function sealFlow(flow: LoginFlow, key: Buffer) {
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(flow)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", typ: "agent-taskbay:oidc-flow:v1" }).encrypt(key);
}
export async function openFlow(value: string, key: Buffer): Promise<LoginFlow> {
  const { plaintext, protectedHeader } = await compactDecrypt(value, key, {
    keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
  });
  if (protectedHeader.typ !== "agent-taskbay:oidc-flow:v1") throw new Error("Invalid login flow.");
  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** Provider error codes that mean the client is registered or configured wrongly. */
const MISCONFIGURED = new Set(["invalid_client", "unauthorized_client", "invalid_request", "invalid_scope", "unsupported_response_type", "unsupported_grant_type"]);
const METADATA_MS = 3_600_000, METADATA_RETRY_MS = 60_000;

export class OidcIdentityAdapter {
  private metadata?: { readAt: number; client: Promise<oidc.Configuration> };
  constructor(private readonly config: Config, private readonly fetcher?: oidc.CustomFetch) {}

  /** The provider's metadata, read about hourly. The library keeps the signing keys and reads them again when it meets an unknown one. */
  private client(): Promise<oidc.Configuration> {
    const previous = this.metadata;
    if (previous && Date.now() - previous.readAt < METADATA_MS) return previous.client;
    const current = { readAt: Date.now(), client: this.discover().catch((error) => {
      // What worked an hour ago is better than nobody signing in; ask again soon.
      if (previous) { current.readAt = Date.now() - METADATA_MS + METADATA_RETRY_MS; return previous.client; }
      if (this.metadata === current) this.metadata = undefined;
      throw error;
    }) };
    return (this.metadata = current).client;
  }

  private async discover() {
    const { clientId, clientSecret, clientAuthentication, discoveryUrl, issuer } = this.config;
    const read = (address: string) => oidc.discovery(new URL(address), clientId, { client_secret: clientSecret, id_token_signed_response_alg: "RS256" },
      clientAuthentication === "client_secret_basic" ? oidc.ClientSecretBasic(clientSecret) : oidc.ClientSecretPost(clientSecret), {
        execute: [oidc.enableNonRepudiationChecks], timeout: 10,
        ...(this.fetcher ? { [oidc.customFetch]: this.fetcher } : {}),
      });
    try { return await read(discoveryUrl); } catch (error) {
      // The provider writes its own address with, or without, the final slash. Both are the same provider here.
      const named = error instanceof oidc.ClientError && (error.cause as { body?: { issuer?: unknown } } | undefined)?.body?.issuer;
      if (typeof named !== "string" || named === discoveryUrl || named.replace(/\/$/, "") !== issuer) throw error;
      return read(named);
    }
  }

  async begin(returnTo?: string | null, chooseAccount = false) {
    const client = await this.client();
    const flow: LoginFlow = { state: oidc.randomState(), nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(), returnTo: safeReturnTo(returnTo) };
    const url = oidc.buildAuthorizationUrl(client, { response_type: "code", scope: "openid profile",
      redirect_uri: `${this.config.origin}/api/auth/callback`, state: flow.state, nonce: flow.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: "S256",
      ...(chooseAccount ? { prompt: chooseAccountPrompt(this.config.issuer) } : {}) });
    return { flow, url };
  }

  async complete(url: URL, flow: LoginFlow) {
    // Usually a second tab: its attempt replaced this one in the browser.
    if (url.searchParams.get("state") !== flow.state) throw new SignInRefusal("expired", "The answer belongs to another sign-in attempt.");
    // Canonical configured origin; Host/Forwarded headers never select the redirect URI.
    const callback = new URL("/api/auth/callback", this.config.origin);
    callback.search = url.search;
    const tokens = await oidc.authorizationCodeGrant(await this.client(), callback, {
      expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true,
    });
    // All tokens are discarded here.
    return providerIdentity(this.config.issuer, tokens.claims());
  }
}

/** A production build shortens class names, so the log takes them from here. */
const CLASS_NAMES = [[oidc.AuthorizationResponseError, "AuthorizationResponseError"], [oidc.ResponseBodyError, "ResponseBodyError"],
  [oidc.WWWAuthenticateChallengeError, "WWWAuthenticateChallengeError"], [oidc.ClientError, "ClientError"]] as const;

export interface SignInFailure { reason: SignInReason; error: string; providerCode?: string }

/** The fixed codes of an error and its causes, such as ECONNREFUSED or 28P01. They hold no values. */
export function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  for (let cause = error; cause instanceof Error && codes.length < 3; cause = cause.cause) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9][A-Z0-9_]{2,63}$/.test(code) && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** Sorts a failure for the person and names it for the log: classes, fixed codes and our own texts, never a provider's description or a value. */
export function describeSignInFailure(error: unknown): SignInFailure {
  if (error instanceof SignInRefusal) return { reason: error.reason, error: error.message };
  if (error instanceof AuthenticationConfigurationError) return { reason: "configuration", error: error.message };
  const codes = errorCodes(error);
  const named = [CLASS_NAMES.find(([type]) => error instanceof type)?.[1] ?? (error instanceof Error ? error.name : "Error"), ...codes].join("/");
  if (error instanceof oidc.AuthorizationResponseError || error instanceof oidc.ResponseBodyError) {
    const providerCode = /^[\w.-]{1,64}$/.test(error.error) ? error.error : "unreadable";
    return { reason: providerCode === "access_denied" ? "denied" : MISCONFIGURED.has(providerCode) ? "configuration" : "provider", error: named, providerCode };
  }
  // The token endpoint answers a wrong client secret with a challenge instead of an error body.
  if (error instanceof oidc.WWWAuthenticateChallengeError || codes.includes("OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED")) return { reason: "configuration", error: named };
  if (error instanceof oidc.ClientError || error instanceof TypeError) return { reason: "provider", error: named };
  // Not the provider's side: the database, or a fault of ours.
  return { reason: "configuration", error: named };
}
