import { randomUUID } from "node:crypto";
import { createSubscriptionWorker } from "../runtime/subscriptions";
import { streamConcurrency } from "../runtime/command-limits";
import { startPoolLoop } from "./pool-loop";

/** Keeps one stream per active task open, up to `size`. A quiet stream holds its own slot and nothing else. */
export function startSubscriptionLoop(size = streamConcurrency(), worker = createSubscriptionWorker()) {
  return startPoolLoop({ label: "subscriptions", name: "Subscription worker", size, idleMs: { min: 250, max: 500 },
    create: (shutdown) => ({ runOne: (onClaim) => worker.runOne(randomUUID(), shutdown, onClaim) }) });
}
