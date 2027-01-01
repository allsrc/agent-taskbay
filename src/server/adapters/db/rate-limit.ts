import { LockMode, type EntityManager } from "@mikro-orm/core";
import { RateLimitError } from "../../application/ports/rate-limit";
import { RateBucketEntity } from "./entities";

/** Counts one use of `id` in the current window, a minute unless said otherwise, or throws when the budget is spent. */
export async function takeRateLimit(em: EntityManager, id: string, limit: number, now = new Date(), windowMs = 60_000) {
  return em.transactional(async (tx) => {
    await tx.upsert(RateBucketEntity, { id, count: 0, expiresAt: new Date(now.getTime() + windowMs) },
      { onConflictFields: ["id"], onConflictAction: "ignore" });
    const bucket = await tx.findOneOrFail(RateBucketEntity, {id}, {lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true});
    if (bucket.expiresAt <= now) { bucket.count = 0; bucket.expiresAt = new Date(now.getTime() + windowMs); }
    if (bucket.count >= limit) throw new RateLimitError(bucket.expiresAt.getTime() - now.getTime());
    bucket.count += 1;
    await tx.flush();
  });
}
