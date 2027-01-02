import { LockMode, type EntityManager } from "@mikro-orm/core";
import { RateLimitError } from "../../application/ports/rate-limit";
import { RateBucketEntity } from "./entities";

/** Counts one use of `id` in the current minute, or throws when the budget is spent. */
export async function takeRateLimit(em: EntityManager, id: string, limit: number, now = new Date()) {
  return em.transactional(async (tx) => {
    await tx.upsert(RateBucketEntity, { id, count: 0, expiresAt: new Date(now.getTime() + 60_000) },
      { onConflictFields: ["id"], onConflictAction: "ignore" });
    const bucket = await tx.findOneOrFail(RateBucketEntity, {id}, {lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true});
    if (bucket.expiresAt <= now) { bucket.count = 0; bucket.expiresAt = new Date(now.getTime() + 60_000); }
    if (bucket.count >= limit) throw new RateLimitError();
    bucket.count += 1;
    await tx.flush();
  });
}
