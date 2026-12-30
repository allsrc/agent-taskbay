import { createArtifactCleaner, loadArtifactCleanup } from "../runtime/maintenance";
import { endHeartbeat, heartbeat, reportRetry } from "../runtime/worker-report";

const INTERVAL_MS = 60 * 60_000;

/** Every hour: deletes files nothing uses and delivery records that finished long ago. Each step fails independently. */
export function startMaintenanceLoop() {
  const cleaner = createArtifactCleaner();
  const apply = loadArtifactCleanup() === "on";
  const stopping = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const beat = () => heartbeat("maintenance", 2 * INTERVAL_MS);
  const tick = async () => {
    beat();
    const options = { signal: stopping.signal, onProgress: beat };
    try { await cleaner.deliveries(options); } catch (error) { reportRetry("Delivery cleanup", error); }
    try {
      const report = await cleaner.run({ apply, ...options });
      if (report.deleted) console.info(`Artifact cleanup deleted ${report.deleted} unused files.`);
      else if (!apply && report.listed && report.unused) console.info(`Artifact cleanup found ${report.unused} unused files and kept them (A2A_ARTIFACT_CLEANUP=report).`);
    } catch (error) { reportRetry("Artifact cleanup", error); }
    if (!stopping.signal.aborted) { timer = setTimeout(() => { running = tick(); }, INTERVAL_MS); timer.unref?.(); }
  };
  running = tick();
  return async () => { stopping.abort(); clearTimeout(timer); await running; endHeartbeat("maintenance"); };
}

type WorkerGlobal = typeof globalThis & { __a2aMaintenanceLoopStop?: () => Promise<void> };
export function startEmbeddedMaintenanceLoop() {
  const state = globalThis as WorkerGlobal;
  state.__a2aMaintenanceLoopStop ??= startMaintenanceLoop();
}
