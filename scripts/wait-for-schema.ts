// Waits until the database schema is the one this release needs, then exits 0. The Helm chart runs this from the worker
// image as an init container of the web and worker pods, so new code starts only after the migration job has run.
// A2A_SCHEMA_WAIT_SECONDS sets how long to wait (default 600); a database newer than this release fails at once.
import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
const { loadDatabaseConfig } = await import("../src/server/adapters/db/config");
const { createDatabaseOrm } = await import("../src/server/adapters/db/orm");
const { appliedMigrationNames } = await import("../src/server/runtime/health");
const { waitForSchema } = await import("../src/server/runtime/schema-wait");
const seconds = Number(process.env.A2A_SCHEMA_WAIT_SECONDS || 600);
if (!Number.isInteger(seconds) || seconds < 1) throw new Error("Invalid A2A_SCHEMA_WAIT_SECONDS: use a whole number of seconds, 1 or more.");
const config = loadDatabaseConfig();
await waitForSchema({
  timeoutMs: seconds * 1000,
  async appliedMigrations() {
    const orm = await createDatabaseOrm(config);
    try { return await appliedMigrationNames(orm); } finally { await orm.close(true); }
  },
});
