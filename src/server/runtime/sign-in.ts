import { createHash } from "node:crypto";
import { personActor, type PersonActor } from "../application/ports/actor";
import { RateLimitError } from "../application/ports/rate-limit";
import { loadAuthConfig, type AuthConfig } from "../adapters/auth/config";
import { describeSignInFailure, OidcIdentityAdapter, openFlow, opaqueToken, safeReturnTo, sealFlow, tokenHash, type LoginFlow, type SignInFailure } from "../adapters/auth/oidc";
import { SignInRefusal } from "../adapters/auth/provider";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { DatabaseIdentityRepository } from "../adapters/db/identity-repository";
import { withRequestEntityManager } from "../adapters/db/orm";
import type { SignInReason } from "../../shared/sign-in";
import { publicSecurityRateLimit } from "./rate-limit";
import { taskDiscoveryCap } from "./runtime-config";

export type { SignInReason } from "../../shared/sign-in";
export { safeReturnTo } from "../adapters/auth/oidc";

const ATTEMPT_MS = 600_000;

/** The only thing a browser learns about a failed sign-in. The log has the cause. */
export class SignInError extends Error {
  constructor(readonly reason: SignInReason, /** The page the person wanted, when the attempt still tells. */ readonly returnTo?: string,
    /** The browser's attempt is still good, so its cookie must stay. */ readonly attemptOpen = false) { super(`Sign-in failed: ${reason}.`); }
}

type OidcConfig = Extract<AuthConfig, { mode: "oidc" }>;

function oidcConfig(): OidcConfig {
  const config = loadAuthConfig();
  if (config.mode !== "oidc") throw new SignInRefusal("configuration", "This server uses development sign-in.");
  return config;
}

// Next.js bundles each route on its own, so what a process should have once lives on the global object.
const shared = globalThis as typeof globalThis & { __agentTaskbaySignIn?: { key: string; adapter: OidcIdentityAdapter } };

/** One adapter for each configuration, so the provider's metadata and keys are not fetched for every sign-in. */
function identityAdapter(config: OidcConfig): OidcIdentityAdapter {
  const key = createHash("sha256").update(JSON.stringify([config.discoveryUrl, config.clientId, config.clientSecret, config.clientAuthentication, config.origin])).digest("hex");
  if (shared.__agentTaskbaySignIn?.key !== key) shared.__agentTaskbaySignIn = { key, adapter: new OidcIdentityAdapter(config) };
  return shared.__agentTaskbaySignIn.adapter;
}

/** Writes the one log line of a failed sign-in and returns the error for the route. */
function failed(error: unknown, attempt?: string, returnTo?: string, attemptOpen = false): SignInError {
  const failure: SignInFailure = error instanceof RateLimitError ? { reason: "too_many", error: "More than 240 calls in a minute." } : describeSignInFailure(error);
  console.warn(`[agent-taskbay] sign-in failed: reason=${failure.reason} attempt=${attempt ? tokenHash(attempt).slice(0, 12) : "none"}${failure.providerCode ? ` provider_code=${failure.providerCode}` : ""} error=${failure.error}`);
  return new SignInError(failure.reason, returnTo, attemptOpen);
}

export async function beginSignIn(input: { returnTo: string | null; chooseAccount: boolean }): Promise<{ url: URL; attempt: string }> {
  const attempt = opaqueToken();
  try {
    await publicSecurityRateLimit("login");
    const config = oidcConfig();
    const { flow, url } = await identityAdapter(config).begin(input.returnTo, input.chooseAccount);
    const sealed = await sealFlow(flow, config.flowKey);
    await withRequestEntityManager((em) => new DatabaseIdentityRepository(em).saveLogin(tokenHash(attempt), sealed, new Date(Date.now() + ATTEMPT_MS)));
    return { url, attempt };
  } catch (error) { throw failed(error, attempt, safeReturnTo(input.returnTo)); }
}

const alreadyUsed = () => new SignInRefusal("expired", "The sign-in attempt was already used.");

async function readAttempt(attempt: string, config: OidcConfig): Promise<{ flow: LoginFlow; expired: boolean }> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(attempt)) throw new SignInRefusal("expired", "This browser has no sign-in attempt.");
  const saved = await withRequestEntityManager((em) => new DatabaseIdentityRepository(em).readLogin(tokenHash(attempt), new Date()));
  if (!saved) throw alreadyUsed();
  try { return { flow: await openFlow(saved.encryptedFlow, config.flowKey), expired: saved.expired }; }
  catch { throw new SignInRefusal("expired", "The sign-in attempt was made with another A2A_AUTH_FLOW_KEY."); }
}

export async function completeSignIn(input: { url: URL; attempt: string; previousSession?: string }): Promise<{ token: string; returnTo: string; maxAge: number }> {
  let returnTo: string | undefined, attemptOpen = false;
  try {
    await publicSecurityRateLimit("callback");
    const config = oidcConfig();
    const { flow, expired } = await readAttempt(input.attempt, config);
    returnTo = safeReturnTo(flow.returnTo);
    // Two tabs are signing in. The browser keeps the attempt of the later one, so that one must still work.
    if (input.url.searchParams.get("state") !== flow.state) {
      attemptOpen = true;
      throw new SignInRefusal("expired", "The answer belongs to another sign-in attempt.");
    }
    if (!await withRequestEntityManager((em) => new DatabaseIdentityRepository(em).consumeLogin(tokenHash(input.attempt)))) throw alreadyUsed();
    if (expired) throw new SignInRefusal("expired", "The sign-in attempt was older than 10 minutes.");
    const external = await identityAdapter(config).complete(input.url, flow);
    const token = opaqueToken();
    await withRequestEntityManager((em) => em.transactional(async (tx) => {
      const identities = new DatabaseIdentityRepository(tx), audit = new DatabaseAuditLog(tx);
      const members = await identities.resolveSignIn(external, config.organizationSlug);
      // Picking one could let the second entry approve what the first one asked for.
      if (members.length > 1) throw new SignInRefusal("configuration", `Two members are the same person: memberships ${members.map((member) => member.membershipId).join(" and ")}. Deactivate one of them.`);
      const [member] = members;
      if (!member) throw new SignInRefusal("not_a_member", "No enabled member has this identity.");
      const person = personActor(member, "web");
      if (external.formerSubject && await identities.addSubject(external, member.userId)) {
        await audit.append(member.organizationId, person, { action: "identity.relinked", targetId: member.membershipId });
      }
      // A new sign-in replaces the session this browser had.
      if (input.previousSession) await identities.revokeSession(tokenHash(input.previousSession));
      await identities.createSession(tokenHash(token), member, new Date(Date.now() + config.sessionSeconds * 1000));
      await audit.append(member.organizationId, person, { action: "session.started", targetId: member.membershipId });
    }));
    return { token, returnTo, maxAge: config.sessionSeconds };
  } catch (error) { throw failed(error, input.attempt, returnTo, attemptOpen); }
}

export async function signOut(actor: PersonActor, token?: string): Promise<void> {
  if (!token) return;
  await withRequestEntityManager((em) => em.transactional(async (tx) => {
    await new DatabaseIdentityRepository(tx).revokeSession(tokenHash(token));
    await new DatabaseAuditLog(tx).append(actor.organizationId, actor, { action: "session.ended", targetId: actor.membershipId });
  }));
}

export function sessionView(actor: PersonActor) {
  return { user: { membershipId: actor.membershipId, displayName: actor.displayName, role: actor.role }, mode: loadAuthConfig().mode, taskDiscoveryCap: taskDiscoveryCap() };
}
