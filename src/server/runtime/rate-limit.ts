import { withRequestEntityManager } from "../adapters/db/orm";
import { takeRateLimit } from "../adapters/db/rate-limit";
import type { Principal } from "../application/ports/identity";
import type { Permission } from "../application/services/authorization";

const PER_MINUTE: Record<Permission, number> = { read: 900, operate: 120, administer: 60 };

/** One budget per person and kind of request. */
export async function memberRateLimit(person: Principal, permission: Permission) {
  return withRequestEntityManager((em) => takeRateLimit(em, `user:${person.membershipId}:${permission}`, PER_MINUTE[permission]));
}

/** One budget per entry point for callers that have no identity yet. */
export async function publicSecurityRateLimit(scope: "login" | "callback" | "webhook" | "extended-card") {
  return withRequestEntityManager((em) => takeRateLimit(em, `public:${scope}`, scope === "webhook" ? 1200 : scope === "extended-card" ? 30 : 240));
}
