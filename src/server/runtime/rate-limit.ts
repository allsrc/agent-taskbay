import { createHash } from "node:crypto";
import type { MikroORM } from "@mikro-orm/core";
import { withRequestEntityManager } from "../adapters/db/orm";
import { takeRateLimit } from "../adapters/db/rate-limit";
import type { Principal } from "../application/ports/identity";
import type { Permission } from "../application/services/authorization";

const PER_MINUTE: Record<Permission, number> = { read: 900, operate: 120, administer: 60 };

/** One budget per person and kind of request. */
export async function memberRateLimit(person: Principal, permission: Permission) {
  return withRequestEntityManager((em) => takeRateLimit(em, `user:${person.membershipId}:${permission}`, PER_MINUTE[permission]));
}

const short = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
/** 30 presses a minute for one outside account. Asked only after the proof, so a forged request cannot use it up. */
export const pressRateLimit = (channelId: string, externalId: string, orm?: MikroORM) =>
  withRequestEntityManager((em) => takeRateLimit(em, `press:${channelId}:${short(externalId)}`, 30), orm);
/** 3 link codes an hour to one outside account, whoever asks. */
export const linkCodeRateLimit = (channelId: string, externalId: string, orm?: MikroORM) =>
  withRequestEntityManager((em) => takeRateLimit(em, `code:${channelId}:${short(externalId)}`, 3, undefined, 3_600_000), orm);

/** One test message a minute for each link, by its own person. */
export const linkTestRateLimit = (membershipId: string, accountId: string, orm?: MikroORM) =>
  withRequestEntityManager((em) => takeRateLimit(em, `link-test:${membershipId}:${accountId}`, 1), orm);

/** One budget per entry point for callers that have no identity yet. */
export async function publicSecurityRateLimit(scope: "login" | "callback" | "webhook" | "extended-card") {
  return withRequestEntityManager((em) => takeRateLimit(em, `public:${scope}`, scope === "webhook" ? 1200 : scope === "extended-card" ? 30 : 240));
}
