// Applies pending migrations and exits. The worker container image runs this as its `migrate` command, because the image
// does not carry the MikroORM CLI. It refuses a database newer than this release, like the server does at start.
import nextEnvironment from "@next/env";
nextEnvironment.loadEnvConfig(process.cwd());
const { loadDatabaseConfig } = await import("../src/server/adapters/db/config");
const { createDatabaseOrm } = await import("../src/server/adapters/db/orm");
const { migrateOnStartup } = await import("../src/server/adapters/db/migration-startup");
const config = loadDatabaseConfig();
let orm = await createDatabaseOrm(config);
try {
  orm = await migrateOnStartup(orm, config, () => createDatabaseOrm(config));
  console.info("[agent-taskbay] The database schema is current.");
} finally {
  await orm.close(true);
}
