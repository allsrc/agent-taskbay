export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  // An unsupported deployment shape (for example A2A_TENANCY=multi) stops the server here rather than serving with it.
  const { loadDeploymentProfile } = await import("./server/runtime/deployment");
  loadDeploymentProfile();
  const { loadArtifactStoreConfig } = await import("./server/runtime/artifact-store");
  loadArtifactStoreConfig();
  const { loadArtifactCleanup } = await import("./server/runtime/maintenance");
  loadArtifactCleanup();
  if (process.env.A2A_COMMAND_WORKER_MODE === "external") {
    if ((process.env.A2A_DATABASE_PROFILE ?? "pglite") === "pglite") throw new Error("External command workers require PostgreSQL.");
    return;
  }
  if (process.env.A2A_COMMAND_WORKER_MODE && process.env.A2A_COMMAND_WORKER_MODE !== "embedded") throw new Error("Invalid A2A_COMMAND_WORKER_MODE.");
  const { startEmbeddedCommandLoop } = await import("./server/workers/command-loop");
  startEmbeddedCommandLoop();
  const { startEmbeddedSubscriptionLoop } = await import("./server/workers/subscription-loop");
  startEmbeddedSubscriptionLoop();
  const { startEmbeddedPushLoop } = await import("./server/workers/push-loop");
  startEmbeddedPushLoop();
  const { startEmbeddedReconciliationLoop } = await import("./server/workers/reconciliation-loop");
  startEmbeddedReconciliationLoop();
  const { startEmbeddedFreshnessLoop } = await import("./server/workers/freshness-loop");
  startEmbeddedFreshnessLoop();
  const { startEmbeddedDecisionLoop } = await import("./server/workers/decision-loop");
  startEmbeddedDecisionLoop();
  const { startEmbeddedNotificationLoop } = await import("./server/workers/notification-loop");
  startEmbeddedNotificationLoop();
  const { startEmbeddedMaintenanceLoop } = await import("./server/workers/maintenance-loop");
  startEmbeddedMaintenanceLoop();
}
