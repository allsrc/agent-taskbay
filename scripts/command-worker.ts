import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
if (process.env.A2A_DATABASE_PROFILE !== "postgresql") throw new Error("The separate worker requires PostgreSQL; PGlite uses embedded dispatch.");
const { loadDeploymentProfile } = await import("../src/server/runtime/deployment");
loadDeploymentProfile();
const { loadArtifactStoreConfig } = await import("../src/server/runtime/artifact-store");
loadArtifactStoreConfig();
const { loadArtifactCleanup } = await import("../src/server/runtime/maintenance");
loadArtifactCleanup();
const { selfReviewAllowed } = await import("../src/server/runtime/approval-policy");
selfReviewAllowed();
const { channelsAllowed } = await import("../src/server/runtime/channels/config");
channelsAllowed();
const { startWorkerHealthServer } = await import("../src/server/workers/health-server");
const stopHealth = await startWorkerHealthServer();
const { closeDatabaseOrm } = await import("../src/server/adapters/db/orm");
const { startWorkerLoops } = await import("../src/server/workers/registry");
const stopLoops = startWorkerLoops();
// Keep this entry point alive even while its polling timer is idle.
const keepAlive = setInterval(() => undefined, 60_000);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await stopLoops(); await stopHealth?.(); await closeDatabaseOrm(); clearInterval(keepAlive);
}
process.once("SIGTERM", () => { void shutdown(); });
process.once("SIGINT", () => { void shutdown(); });
