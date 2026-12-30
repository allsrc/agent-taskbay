import { withRequestEntityManager } from "../adapters/db/orm";
import { takeRateLimit } from "../adapters/db/rate-limit";

/** One budget per entry point for callers that have no identity yet. */
export async function publicSecurityRateLimit(scope: "login" | "callback" | "webhook" | "extended-card") {
  return withRequestEntityManager((em) => takeRateLimit(em, `public:${scope}`, scope === "webhook" ? 1200 : scope === "extended-card" ? 30 : 240));
}
