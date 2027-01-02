import { randomUUID } from "node:crypto";
import { createReconciliationWorker } from "../runtime/reconciliation";
import { ensureAutomaticDiscoveryCursors } from "../runtime/discovery-cursors";
import { startPoolLoop } from "./pool-loop";

export function startReconciliationLoop(size = 2) {
  const worker = createReconciliationWorker();
  // Agents set to automatic discovery need list cursors before there is anything to claim.
  void ensureAutomaticDiscoveryCursors().catch(() => console.error("Could not prepare automatic task discovery; it will be retried when an agent page is opened."));
  return startPoolLoop({ label: "reconciliation", name: "Reconciliation worker", size, idleMs: { min: 250, max: 2000 },
    create: (shutdown) => ({ runOne: (onClaim) => worker.runOne(randomUUID(), shutdown, onClaim) }) });
}
