import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
const args = process.argv.slice(2);
if (args.some((arg) => !["--apply", "--offline-pglite"].includes(arg))) throw new Error("Usage: artifacts:clean -- [--apply] [--offline-pglite]");
const { loadDatabaseConfig } = await import("../src/server/adapters/db/config");
const config = loadDatabaseConfig();
if (config.profile === "pglite" && !args.includes("--offline-pglite")) throw new Error("Stop the PGlite web process, then pass --offline-pglite.");
const { createDatabaseOrm } = await import("../src/server/adapters/db/orm");
const { createArtifactCleaner } = await import("../src/server/runtime/maintenance");
const orm = await createDatabaseOrm(config);
try {
  if ((await orm.migrator.getPending()).length) throw new Error("Apply pending database migrations before cleaning.");
  const apply = args.includes("--apply");
  const report = await createArtifactCleaner({ orm }).run({ apply, listNow: true });
  console.log(apply ? `Deleted ${report.deleted} unused files.` : `Found ${report.unused} unused files. Nothing was deleted; pass --apply to delete them.`);
} finally { await orm.close(true); }
