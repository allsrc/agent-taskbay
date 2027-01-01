export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  // A setting that this version cannot run with, such as A2A_TENANCY=multi, throws here. Next.js logs the error, keeps running and answers every
  // request with 500, also /api/health/live. So nothing is served with it, but the process does not end.
  const { loadDeploymentProfile } = await import("./server/runtime/deployment");
  loadDeploymentProfile();
  const { loadArtifactStoreConfig } = await import("./server/runtime/artifact-store");
  loadArtifactStoreConfig();
  const { loadArtifactCleanup } = await import("./server/runtime/maintenance");
  loadArtifactCleanup();
  const { selfReviewAllowed } = await import("./server/runtime/approval-policy");
  selfReviewAllowed();
  const { channelsAllowed } = await import("./server/runtime/channels/config");
  channelsAllowed();
  if (process.env.A2A_COMMAND_WORKER_MODE === "external") {
    if ((process.env.A2A_DATABASE_PROFILE ?? "pglite") === "pglite") throw new Error("External command workers require PostgreSQL.");
    return;
  }
  if (process.env.A2A_COMMAND_WORKER_MODE && process.env.A2A_COMMAND_WORKER_MODE !== "embedded") throw new Error("Invalid A2A_COMMAND_WORKER_MODE.");
  const { startWorkerLoops } = await import("./server/workers/registry");
  startWorkerLoops();
}
