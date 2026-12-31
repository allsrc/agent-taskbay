import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadAuthConfig } from "./config";
import { describeSignInFailure, OidcIdentityAdapter, type LoginFlow } from "./oidc";

// Shaped after each provider's documentation. No real Entra, Okta or Google tenant takes part.
const TENANT = "11111111-1111-4111-8111-111111111111", OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const ENTRA = `https://login.microsoftonline.com/${TENANT}/v2.0`;
const base = { NODE_ENV: "production", A2A_AUTH_MODE: "oidc", A2A_OIDC_CLIENT_ID: "console", A2A_OIDC_CLIENT_SECRET: "fixture+secret/=", A2A_AUTH_ORIGIN: "https://console.example.test",
  A2A_AUTH_ORGANIZATION_SLUG: "tenant", A2A_AUTH_FLOW_KEY: "ab".repeat(32) };
const configured = (issuer: string, more: Record<string, string> = {}) => {
  const config = loadAuthConfig({ ...base, A2A_OIDC_ISSUER: issuer, ...more });
  if (config.mode !== "oidc") throw new Error("Expected OIDC."); return config;
};

let key: CryptoKeyPair, nextKey: CryptoKeyPair;
beforeAll(async () => { [key, nextKey] = await Promise.all([generateKeyPair("RS256"), generateKeyPair("RS256")]); });
afterEach(() => { vi.useRealTimers(); });

interface Provider { issuer: string; claims?: Record<string, unknown>; basicOnly?: boolean; rotated?: boolean; down?: boolean; metadata?: Record<string, unknown> }

/** A provider that answers for the adapter, and a list of what it was asked. */
function signIn(provider: Provider, config = configured(provider.issuer)) {
  const calls: string[] = []; let flow: LoginFlow;
  const adapter = new OidcIdentityAdapter(config, async (input, init) => {
    const url = String(input);
    if (url.includes(".well-known")) {
      calls.push(url);
      if (provider.down) throw new TypeError("fetch failed", { cause: Object.assign(new Error("private-host"), { code: "ECONNREFUSED" }) });
      return Response.json({ issuer: provider.issuer, authorization_endpoint: "https://idp.example.test/authorize", token_endpoint: "https://idp.example.test/token", jwks_uri: "https://idp.example.test/jwks", ...provider.metadata });
    }
    const [pair, kid] = provider.rotated ? [nextKey, "next"] : [key, "first"];
    if (url.endsWith("/jwks")) { calls.push("jwks"); return Response.json({ keys: [{ ...await exportJWK(pair.publicKey), kid, use: "sig" }] }); }
    calls.push("token");
    const authorization = new Headers(init.headers).get("authorization"), form = init.body as URLSearchParams;
    if (provider.basicOnly && !authorization) return Response.json({ error: "invalid_client", error_description: "private-description" }, { status: 401 });
    if (authorization) expect(Buffer.from(authorization.slice(6), "base64").toString().split(":").map(decodeURIComponent)).toEqual(["console", base.A2A_OIDC_CLIENT_SECRET]);
    expect(form.has("client_secret")).toBe(!authorization);
    const token = await new SignJWT({ nonce: flow.nonce, sub: "pairwise-sub", ...provider.claims }).setProtectedHeader({ alg: "RS256", kid })
      .setIssuer(provider.issuer).setAudience("console").setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);
    return Response.json({ token_type: "Bearer", access_token: "x", id_token: token });
  });
  const run = async (answer: Record<string, string> = { code: "c" }) => {
    ({ flow } = await adapter.begin("/tasks"));
    return adapter.complete(new URL(`https://console.example.test/api/auth/callback?${new URLSearchParams({ state: flow.state, ...answer })}`), flow);
  };
  return { adapter, calls, run };
}
const failure = async (attempt: Promise<unknown>) => describeSignInFailure(await attempt.then(() => { throw new Error("Expected a failure."); }, (error: unknown) => error));

describe("Microsoft Entra ID", () => {
  it.each([ENTRA, `${ENTRA}/`, `https://login.microsoftonline.us/${TENANT}/v2.0`, `https://login.partner.microsoftonline.cn/${TENANT}/v2.0`])("names a person by Object ID at %s", async (address) => {
    const issuer = address.replace(/\/$/, "");
    const { run, calls } = signIn({ issuer, claims: { oid: "object-id", tid: TENANT } }, configured(address));
    expect(await run()).toEqual({ issuer, subject: "object-id", formerSubject: "pairwise-sub" });
    expect(calls[0]).toBe(`${issuer}/.well-known/openid-configuration`);
  });

  it.each(["common/v2.0", "organizations/v2.0", "consumers/v2.0", "9188040d-6c67-4c5b-b112-36a304b66dad/v2.0", "contoso.onmicrosoft.com/v2.0", TENANT, `${TENANT}/v1.0`, `${TENANT}/v2.0/more`, ""])("refuses the address form '%s' and says which one it takes", (path) => {
    expect(() => configured(`https://login.microsoftonline.com/${path}`)).toThrow("A2A_OIDC_ISSUER must be https://login.microsoftonline.com/<tenant ID>/v2.0");
  });
  it.each([`https://sts.windows.net/${TENANT}/`, `https://login.windows.net/${TENANT}`])("refuses the older address %s", (issuer) => {
    expect(() => configured(issuer)).toThrow("A2A_OIDC_ISSUER must be https://login.microsoftonline.com/<tenant ID>/v2.0");
  });

  it.each([
    ["no Object ID", { tid: TENANT }, "has no Object ID"],
    ["an Object ID that is not text", { oid: 7, tid: TENANT }, "has no Object ID"],
    ["another tenant", { oid: "object-id", tid: OTHER_TENANT }, "another Entra tenant"],
    ["no tenant", { oid: "object-id" }, "another Entra tenant"],
  ])("refuses a token with %s", async (_name, claims, text) => {
    expect(await failure(signIn({ issuer: ENTRA, claims }).run())).toEqual({ reason: "configuration", error: expect.stringContaining(text) });
  });
});

describe("Okta", () => {
  it.each(["https://example.okta.com", "https://example.okta.com/oauth2/default"])("signs in at %s by subject", async (issuer) => {
    // `oid` and `tid` mean nothing outside Entra.
    expect(await signIn({ issuer, claims: { oid: "ignored", tid: "ignored", amr: ["pwd", "mfa"] } }).run()).toEqual({ issuer, subject: "pairwise-sub" });
  });
  it("needs the Basic setting for an application that accepts nothing else", async () => {
    const provider = { issuer: "https://example.okta.com", basicOnly: true };
    expect(await failure(signIn(provider).run())).toEqual({ reason: "configuration", error: "ResponseBodyError/OAUTH_RESPONSE_BODY_ERROR", providerCode: "invalid_client" });
    expect(await signIn(provider, configured(provider.issuer, { A2A_OIDC_CLIENT_AUTH: "client_secret_basic" })).run()).toEqual({ issuer: provider.issuer, subject: "pairwise-sub" });
  });
  it("tells a refused person from a broken provider and keeps the description out", async () => {
    const answer = (error: string) => failure(signIn({ issuer: "https://example.okta.com" }).run({ error, error_description: "private-description" }));
    expect(await answer("access_denied")).toEqual({ reason: "denied", error: "AuthorizationResponseError/OAUTH_AUTHORIZATION_RESPONSE_ERROR", providerCode: "access_denied" });
    expect(await answer("server_error")).toMatchObject({ reason: "provider", providerCode: "server_error" });
    expect(await answer("invalid_scope")).toMatchObject({ reason: "configuration", providerCode: "invalid_scope" });
    expect(await answer("made up\nlog line")).toMatchObject({ reason: "provider", providerCode: "unreadable" });
  });
});

it("signs in at Google, whose tokens carry no auth_time", async () => {
  expect(await signIn({ issuer: "https://accounts.google.com" }).run()).toEqual({ issuer: "https://accounts.google.com", subject: "pairwise-sub" });
});

it("asks for another account the way each provider understands", async () => {
  for (const [issuer, prompt] of [[ENTRA, "select_account"], ["https://accounts.google.com", "select_account"], ["https://example.okta.com", "login"]]) {
    const { adapter } = signIn({ issuer });
    expect((await adapter.begin("/tasks", true)).url.searchParams.get("prompt")).toBe(prompt);
    expect((await adapter.begin("/tasks")).url.searchParams.has("prompt")).toBe(false);
  }
});

describe("the provider's address", () => {
  const plain = "https://idp.example.test/application/o/console";
  it.each([[`${plain}/`, `${plain}/`, 1], [plain, `${plain}/`, 2], [`${plain}/`, plain, 2]])("works configured as %s when the provider calls itself %s", async (setting, issuer, reads) => {
    const config = configured(setting);
    const { run, calls } = signIn({ issuer }, config);
    expect(config).toMatchObject({ discoveryUrl: setting, issuer: plain });
    expect(await run()).toEqual({ issuer: plain, subject: "pairwise-sub" });
    expect(calls.filter((call) => call.includes(".well-known"))).toHaveLength(reads);
  });
  it("refuses a provider that calls itself something else", async () => {
    expect(await failure(signIn({ issuer: "https://other.example.test" }, configured(plain)).run())).toMatchObject({ reason: "configuration" });
  });
});

describe("one adapter for many sign-ins", () => {
  it("reads metadata once an hour and signing keys when it needs them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const provider: Provider = { issuer: "https://idp.example.test" };
    const { run, calls } = signIn(provider);
    const reads = () => calls.filter((call) => call.includes(".well-known")).length;
    await run(); await run();
    expect(reads()).toBe(1); expect(calls.filter((call) => call === "jwks")).toHaveLength(1);
    // The provider changes its key: the next sign-in reads the keys again, not the metadata.
    provider.rotated = true; vi.setSystemTime(Date.now() + 61_000);
    expect(await run()).toEqual({ issuer: provider.issuer, subject: "pairwise-sub" });
    expect(reads()).toBe(1); expect(calls.filter((call) => call === "jwks")).toHaveLength(2);
    vi.setSystemTime(Date.now() + 3_600_000); await run();
    expect(reads()).toBe(2);
  });
  it("keeps working on what it knows while the metadata cannot be read, and recovers from a failed first read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const provider: Provider = { issuer: "https://idp.example.test", down: true };
    const { run, calls } = signIn(provider);
    expect(await failure(run())).toEqual({ reason: "provider", error: "TypeError/ECONNREFUSED" });
    provider.down = false; await run();
    provider.down = true; vi.setSystemTime(Date.now() + 3_600_000);
    await run(); await run();
    expect(calls.filter((call) => call.includes(".well-known"))).toHaveLength(3); // Not again for the second one: a minute later.
    vi.setSystemTime(Date.now() + 60_000); provider.down = false; await run();
    expect(calls.filter((call) => call.includes(".well-known"))).toHaveLength(4);
  });
});

it("says which setting is wrong and never shows its value", () => {
  for (const [name, value] of [["A2A_OIDC_ISSUER", "http://private.test"], ["A2A_OIDC_ISSUER", "https://user:private@idp.test"], ["A2A_OIDC_ISSUER", "private"], ["A2A_OIDC_ISSUER", ""], ["A2A_AUTH_ORIGIN", "https://private.test/path"],
    ["A2A_AUTH_FLOW_KEY", "private"], ["A2A_AUTH_SESSION_SECONDS", "59"], ["A2A_OIDC_CLIENT_AUTH", "private_key_jwt"], ["A2A_OIDC_CLIENT_ID", ""], ["A2A_OIDC_CLIENT_SECRET", ""], ["A2A_AUTH_ORGANIZATION_SLUG", ""], ["A2A_AUTH_MODE", "private"]]) {
    let message = "";
    try { loadAuthConfig({ ...base, A2A_OIDC_ISSUER: "https://idp.test", [name]: value }); } catch (error) { message = (error as Error).message; }
    expect(message).toMatch(new RegExp(`^Authentication is not configured correctly\\. .*${name}`)); expect(message).not.toMatch(/private/);
  }
});
