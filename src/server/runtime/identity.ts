import type { MikroORM } from "@mikro-orm/core";
import type { Principal } from "../application/ports/identity";
import { bootstrapDefaultLocalOrganization } from "../adapters/db/default-organization";
import { DatabaseIdentityRepository, provisionIdentity } from "../adapters/db/identity-repository";
import { withRequestEntityManager } from "../adapters/db/orm";
import { DatabaseOpenError } from "../adapters/db/pglite-guard";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { AuthenticationConfigurationError, loadAuthConfig } from "../adapters/auth/config";
import { tokenHash } from "../adapters/auth/oidc";

export const SESSION_COOKIE = "__Host-a2a-session";
export const LOGIN_COOKIE = "__Host-a2a-login";

export async function resolvePrincipal(cookie?: string, orm?: MikroORM): Promise<Principal | undefined> {
  const config = loadAuthConfig();
  return withRequestEntityManager(async (em) => {
    const identity = new DatabaseIdentityRepository(em);
    if (config.mode === "development") {
      const org = await bootstrapDefaultLocalOrganization(createPersistenceRepositories(em).organizations);
      const existing = await identity.resolveExternal("agent-taskbay:development", "local-operator", org.slug);
      // A disabled membership/user stays disabled; development does not reactivate it.
      if (existing) return existing;
      const { ExternalIdentityEntity } = await import("../adapters/db/entities");
      if (await em.findOne(ExternalIdentityEntity, { issuer: "agent-taskbay:development", subject: "local-operator" })) return;
      return provisionIdentity(em, { issuer: "agent-taskbay:development", subject: "local-operator", organizationId: org.id,
        displayName: "Local operator", role: "admin" });
    }
    if (!cookie || !/^[A-Za-z0-9_-]{43}$/.test(cookie)) return;
    return identity.resolveSession(tokenHash(cookie), new Date());
  }, orm);
}

/** Where browser requests must come from: the configured origin, or anywhere local while development sign-in is on. */
export function requiredOrigin(): { development: true } | { development: false; origin: string } {
  const config = loadAuthConfig();
  return config.mode === "oidc" ? { development: false, origin: config.origin } : { development: true };
}

/** Whether everyone is the local administrator. An invalid configuration is not: starting to sign in then says what is wrong. */
export function usesDevelopmentSignIn(): boolean {
  try { return loadAuthConfig().mode === "development"; } catch { return false; }
}

let reported: string | undefined;

/** Explains in the log why nobody can be identified, once for each cause and not for every page. Database errors are named, never quoted. */
export function reportIdentityFailure(error: unknown) {
  const cause = error instanceof AuthenticationConfigurationError || error instanceof DatabaseOpenError ? error.message : error instanceof Error ? error.name : "Error";
  if (cause === reported) return;
  reported = cause;
  console.error(`[agent-taskbay] identity service unavailable: ${cause}`);
}

/** Code that does not take an actor yet still reads the signed-in person from here. */
export { withPrincipal } from "../adapters/auth/principal-context";
