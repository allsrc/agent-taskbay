export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  // An unsupported deployment shape (for example A2A_TENANCY=multi) stops the server here rather than serving with it.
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
