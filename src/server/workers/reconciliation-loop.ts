import { randomUUID } from "node:crypto";
import { createReconciliationWorker } from "../runtime/reconciliation";
import { ensureAutomaticDiscoveryCursors } from "../runtime/discovery-cursors";
import { endHeartbeat, heartbeat, reportRetry } from "../runtime/worker-report";

export function startReconciliationLoop(concurrency = 2) {
  const worker = createReconciliationWorker();
  // Agents set to automatic discovery need list cursors before there is anything to claim.
  void ensureAutomaticDiscoveryCursors().catch(() => console.error("Could not prepare automatic task discovery; it will be retried when an agent page is opened."));
  const shutdown = new AbortController();
  const loops = Array.from({ length: concurrency }, async (_, slot) => {
    while (!shutdown.signal.aborted) {
      heartbeat(`reconciliation-${slot + 1}`);
      let worked = false;
      try { worked = await worker.runOne(randomUUID(), shutdown.signal); }
      catch (error) { reportRetry("Reconciliation worker", error); }
      if (!worked) await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); shutdown.signal.removeEventListener("abort", done); resolve(); };
        const timer = setTimeout(done, 250); timer.unref?.();
        shutdown.signal.addEventListener("abort", done, { once: true });
        if (shutdown.signal.aborted) done();
      });
    }
  });
  return async () => {
    shutdown.abort(); await Promise.all(loops);
    for (let slot = 1; slot <= concurrency; slot++) endHeartbeat(`reconciliation-${slot}`);
  };
}
type WorkerGlobal = typeof globalThis & { __a2aReconciliationLoopStop?: () => Promise<void> };
export function startEmbeddedReconciliationLoop() {
  const state = globalThis as WorkerGlobal;
  state.__a2aReconciliationLoopStop ??= startReconciliationLoop();
}
