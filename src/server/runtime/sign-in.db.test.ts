import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { personActor } from "../application/ports/actor";
import { tokenHash } from "../adapters/auth/oidc";
import { ExternalIdentityEntity, LoginAttemptEntity, MembershipEntity, OrganizationEntity, RateBucketEntity, SecurityAuditEntity, UserSessionEntity } from "../adapters/db/entities";
import { DatabaseIdentityRepository, provisionIdentity } from "../adapters/db/identity-repository";
import { closeDatabaseOrm, getDatabaseOrm } from "../adapters/db/orm";
import { beginSignIn, completeSignIn, sessionView, SignInError, signOut } from "./sign-in";

const TENANT = "11111111-1111-4111-8111-111111111111", ENTRA = `https://login.microsoftonline.com/${TENANT}/v2.0`, PLAIN = "https://idp.example.test";
const SECRET = "fixture-client-secret", CODE = "fixture-code", DESCRIPTION = "private-description";
let directory = "", organizationId = "", log: string[] = [];
let key: CryptoKeyPair, nonce = "", claims: Record<string, unknown> = {}, broken = false;

function provider(issuer: string) {
  vi.stubEnv("A2A_OIDC_ISSUER", issuer);
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    if (broken) throw new TypeError("fetch failed", { cause: Object.assign(new Error("private-host"), { code: "ENOTFOUND" }) });
    if (url.includes(".well-known")) return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
    if (url.endsWith("/jwks")) return Response.json({ keys: [{ ...await exportJWK(key.publicKey), kid: "one", use: "sig" }] });
    return Response.json({ token_type: "Bearer", access_token: "fixture-access-token", id_token: await new SignJWT({ nonce, ...claims }).setProtectedHeader({ alg: "RS256", kid: "one" })
      .setIssuer(issuer).setAudience("console").setIssuedAt().setExpirationTime("5m").sign(key.privateKey) });
  });
}
const em = async () => (await getDatabaseOrm()).em.fork();
const add = async (issuer: string, subject: string, displayName = subject) => provisionIdentity(await em(), { issuer, subject, organizationId, displayName, role: "operator" });
const enable = async (membershipId: string, enabled: boolean) => (await em()).nativeUpdate(MembershipEntity, { id: membershipId }, { enabled });

async function begin(returnTo: string | null = "/approvals/1?tab=a") {
  const { url, attempt } = await beginSignIn({ returnTo, chooseAccount: false });
  nonce = url.searchParams.get("nonce")!;
  const answer = (more: Record<string, string> = { code: CODE }) => new URL(`https://ignored.example.test/api/auth/callback?${new URLSearchParams({ state: url.searchParams.get("state")!, ...more })}`);
  return { attempt, answer };
}
async function signIn(previousSession?: string) {
  const { attempt, answer } = await begin();
  const { token, ...rest } = await completeSignIn({ url: answer(), attempt, previousSession });
  return { ...rest, token, person: await new DatabaseIdentityRepository(await em()).resolveSession(tokenHash(token), new Date()) };
}
async function refusal(attempt: Promise<unknown>) {
  const error = await attempt.then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(SignInError);
  const { reason, returnTo, attemptOpen } = error as SignInError;
  return { reason, returnTo, ...(attemptOpen ? { attemptOpen } : {}) };
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "taskbay-sign-in-"));
  key = await generateKeyPair("RS256");
});
beforeEach(async () => {
  for (const [name, value] of Object.entries({ A2A_DATABASE_PROFILE: "pglite", A2A_DATABASE_URL: undefined, A2A_PGLITE_DATA_DIR: join(directory, "db"), A2A_AUTO_MIGRATE: "true", A2A_AUTH_MODE: "oidc", A2A_AUTH_ORIGIN: "https://console.example.test",
    A2A_OIDC_CLIENT_ID: "console", A2A_OIDC_CLIENT_SECRET: SECRET, A2A_OIDC_CLIENT_AUTH: "", A2A_AUTH_ORGANIZATION_SLUG: "local", A2A_AUTH_FLOW_KEY: "cd".repeat(32), A2A_AUTH_SESSION_SECONDS: "600" })) vi.stubEnv(name, value);
  log = []; broken = false; claims = { sub: "known" };
  vi.spyOn(console, "warn").mockImplementation((line: string) => { log.push(line); });
  organizationId = (await (await em()).findOneOrFail(OrganizationEntity, { slug: "local" })).id;
  provider(PLAIN);
}, 60_000);
afterEach(() => {
  const text = log.join("\n");
  for (const secret of [SECRET, CODE, DESCRIPTION, "private-host", "fixture-access-token", nonce || "none", "eyJ"]) expect(text).not.toContain(secret);
  vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks();
});
afterAll(async () => { await closeDatabaseOrm(); await rm(directory, { recursive: true, force: true }); }, 60_000);

describe("a sign-in that works", () => {
  it("ends at the page the person wanted, replaces the old session and is in the audit trail", async () => {
    const member = await add(PLAIN, "known", "Ada");
    const first = await signIn();
    expect(first).toMatchObject({ returnTo: "/approvals/1?tab=a", maxAge: 600, person: member });
    const second = await signIn(first.token);
    const sessions = await (await em()).find(UserSessionEntity, {});
    expect(sessions.map((session) => session.tokenHash)).toEqual([tokenHash(second.token)]);
    const actor = personActor(member, "web");
    expect(sessionView(actor)).toEqual({ user: { membershipId: member.membershipId, displayName: "Ada", role: "operator" }, mode: "oidc", taskDiscoveryCap: "browse" });
    await signOut(actor, second.token);
    expect(await (await em()).count(UserSessionEntity, {})).toBe(0);
    const facts = await (await em()).find(SecurityAuditEntity, { targetId: member.membershipId, actorUserId: member.userId }, { orderBy: { createdAt: "asc" } });
    expect(facts.map(({ action, surface }) => [action, surface])).toEqual([["session.started", "web"], ["session.started", "web"], ["session.ended", "web"]]);
    expect(log).toEqual([]);
  });
});

describe("people of Microsoft Entra ID", () => {
  beforeEach(() => { provider(ENTRA); });
  const subjects = async (userId: string) => (await (await em()).find(ExternalIdentityEntity, { userId }, { orderBy: { subject: "asc" } })).map(({ subject }) => subject);

  it("known by `sub` stay the same person and get their Object ID added once", async () => {
    const member = await add(ENTRA, "sub-1");
    claims = { sub: "sub-1", oid: "oid-1", tid: TENANT };
    expect((await signIn()).person).toEqual(member);
    expect((await signIn()).person).toEqual(member);
    expect(await subjects(member.userId)).toEqual(["oid-1", "sub-1"]);
    expect(await (await em()).find(SecurityAuditEntity, { action: "identity.relinked" })).toMatchObject([{ targetId: member.membershipId, actorUserId: member.userId, surface: "web" }]);
    // The Object ID is enough from now on, for example when the app registration changes and with it every `sub`.
    claims = { ...claims, sub: "sub-of-another-app" };
    expect((await signIn()).person).toEqual(member);
  });

  it("added by Object ID need nothing else", async () => {
    const member = await add(ENTRA, "oid-2");
    claims = { sub: "sub-2", oid: "oid-2", tid: TENANT };
    expect((await signIn()).person).toEqual(member);
    expect(await subjects(member.userId)).toEqual(["oid-2"]);
  });

  it("who were added twice are refused until one of the two is deactivated", async () => {
    const old = await add(ENTRA, "sub-3"), again = await add(ENTRA, "oid-3");
    claims = { sub: "sub-3", oid: "oid-3", tid: TENANT };
    const { attempt, answer } = await begin();
    expect(await refusal(completeSignIn({ url: answer(), attempt }))).toEqual({ reason: "configuration", returnTo: "/approvals/1?tab=a" });
    expect(log).toHaveLength(1); expect(log[0]).toContain(old.membershipId); expect(log[0]).toContain(again.membershipId);
    expect(await (await em()).count(UserSessionEntity, { membershipId: { $in: [old.membershipId, again.membershipId] } })).toBe(0);
    await enable(again.membershipId, false);
    expect((await signIn()).person).toEqual(old);
    expect(await subjects(again.userId)).toEqual(["oid-3"]); // The Object ID stays where the administrator put it.
    await enable(again.membershipId, true); await enable(old.membershipId, false);
    expect((await signIn()).person).toEqual(again);
    await enable(again.membershipId, false);
    const last = await begin();
    expect(await refusal(completeSignIn({ url: last.answer(), attempt: last.attempt }))).toMatchObject({ reason: "not_a_member" });
  });
});

describe("a sign-in that fails", () => {
  const lines = () => log.map((line) => line.replace(/attempt=[0-9a-f]{12}/, "attempt=ID"));

  it("is denied by the provider", async () => {
    const { attempt, answer } = await begin();
    expect(await refusal(completeSignIn({ url: answer({ error: "access_denied", error_description: DESCRIPTION }), attempt }))).toEqual({ reason: "denied", returnTo: "/approvals/1?tab=a" });
    expect(lines()).toEqual(["[agent-taskbay] sign-in failed: reason=denied attempt=ID provider_code=access_denied error=AuthorizationResponseError/OAUTH_AUTHORIZATION_RESPONSE_ERROR"]);
    expect(log[0]).toContain(tokenHash(attempt).slice(0, 12)); expect(log[0]).not.toContain(attempt);
  });
  it("is of somebody who is not a member", async () => {
    claims = { sub: "stranger" };
    const { attempt, answer } = await begin();
    expect(await refusal(completeSignIn({ url: answer(), attempt }))).toEqual({ reason: "not_a_member", returnTo: "/approvals/1?tab=a" });
    expect(lines()).toEqual(["[agent-taskbay] sign-in failed: reason=not_a_member attempt=ID error=No enabled member has this identity."]);
  });
  it("has no attempt, an old one, a used one or somebody else's", async () => {
    expect(await refusal(completeSignIn({ url: new URL(`https://x.test/?code=${CODE}`), attempt: "" }))).toEqual({ reason: "expired", returnTo: undefined });
    const late = await begin();
    await (await em()).nativeUpdate(LoginAttemptEntity, { tokenHash: tokenHash(late.attempt) }, { expiresAt: new Date(Date.now() - 1000) });
    await begin(); // Starting another one does not forget it.
    expect(await refusal(completeSignIn({ url: late.answer(), attempt: late.attempt }))).toEqual({ reason: "expired", returnTo: "/approvals/1?tab=a" });
    expect(await refusal(completeSignIn({ url: late.answer(), attempt: late.attempt }))).toEqual({ reason: "expired", returnTo: undefined });
    const forgotten = await begin();
    await (await em()).nativeUpdate(LoginAttemptEntity, { tokenHash: tokenHash(forgotten.attempt) }, { expiresAt: new Date(Date.now() - 3_700_000) });
    await begin();
    expect(await (await em()).count(LoginAttemptEntity, { tokenHash: tokenHash(forgotten.attempt) })).toBe(0);
  });
  it("is the earlier of two tabs, and the later one still works", async () => {
    const member = await add(PLAIN, "two-tabs"); claims = { sub: "two-tabs" };
    const earlier = await begin("/agents"), later = await begin("/inbox");
    // The browser has one cookie, so both answers come with the attempt of the later tab.
    expect(await refusal(completeSignIn({ url: earlier.answer(), attempt: later.attempt }))).toEqual({ reason: "expired", returnTo: "/inbox", attemptOpen: true });
    const { token, returnTo } = await completeSignIn({ url: later.answer(), attempt: later.attempt });
    expect(returnTo).toBe("/inbox");
    expect(await new DatabaseIdentityRepository(await em()).resolveSession(tokenHash(token), new Date())).toEqual(member);
    expect(await refusal(completeSignIn({ url: later.answer(), attempt: later.attempt }))).toEqual({ reason: "expired", returnTo: undefined });
  });
  it("cannot reach the provider, at the start and at the end", async () => {
    broken = true; vi.stubEnv("A2A_OIDC_CLIENT_ID", "not-cached-yet");
    expect(await refusal(beginSignIn({ returnTo: "//evil.test", chooseAccount: false }))).toEqual({ reason: "provider", returnTo: "/tasks" });
    vi.stubEnv("A2A_OIDC_CLIENT_ID", "console"); broken = false;
    const { attempt, answer } = await begin();
    broken = true;
    expect(await refusal(completeSignIn({ url: answer(), attempt }))).toMatchObject({ reason: "provider" });
    expect(lines()).toEqual(Array(2).fill("[agent-taskbay] sign-in failed: reason=provider attempt=ID error=TypeError/ENOTFOUND"));
  });
  it("meets a wrong configuration", async () => {
    vi.stubEnv("A2A_OIDC_ISSUER", "https://login.microsoftonline.com/common/v2.0");
    expect(await refusal(beginSignIn({ returnTo: "/agents", chooseAccount: false }))).toEqual({ reason: "configuration", returnTo: "/agents" });
    expect(log[0]).toContain("A2A_OIDC_ISSUER must be https://login.microsoftonline.com/<tenant ID>/v2.0");
  });
  it("comes after too many others", async () => {
    await (await em()).upsertMany(RateBucketEntity, ["login", "callback"].map((scope) => ({ id: `public:${scope}`, count: 240, expiresAt: new Date(Date.now() + 60_000) })));
    expect(await refusal(beginSignIn({ returnTo: "/agents", chooseAccount: false }))).toEqual({ reason: "too_many", returnTo: "/agents" });
    expect(await refusal(completeSignIn({ url: new URL("https://x.test/"), attempt: "" }))).toMatchObject({ reason: "too_many" });
    await (await em()).nativeDelete(RateBucketEntity, {});
  });
});
