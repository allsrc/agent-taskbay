import { DB_SCHEMA_VERSION, schemaVersionOf } from "../adapters/db/schema-version";

export type SchemaWaitOptions = {
  /** Names of the applied migrations; rejects while the database cannot be reached. */
  appliedMigrations(): Promise<string[]>;
  timeoutMs: number;
  intervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
};

/**
 * Waits until the database schema is the one this release needs. Used before a web or worker container starts, so that
 * new code never runs against a schema its migration has not reached yet. Resolves when current; rejects at once for a
 * database newer than this release, and after `timeoutMs` for one that stays behind or unreachable.
 */
export async function waitForSchema(options: SchemaWaitOptions): Promise<void> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = options.log ?? ((message: string) => console.info(`[agent-taskbay] ${message}`));
  const deadline = now() + options.timeoutMs;
  let last = "";
  for (;;) {
    let state: string;
    try {
      const version = schemaVersionOf(await options.appliedMigrations()) ?? 0;
      if (version === DB_SCHEMA_VERSION) {
        log(`The database schema is v${version}, as this release needs.`);
        return;
      }
      if (version > DB_SCHEMA_VERSION) {
        throw new SchemaAheadError(`This database is at schema v${version}, newer than the v${DB_SCHEMA_VERSION} this release knows. Deploy the newer release, or restore a backup taken before the upgrade.`);
      }
      state = `Waiting for migrations: the database schema is v${version}; this release needs v${DB_SCHEMA_VERSION}.`;
    } catch (error) {
      if (error instanceof SchemaAheadError) throw error;
      // Driver messages can carry connection details, so only the error's name is logged.
      state = `Waiting for the database: ${error instanceof Error ? error.name : "Error"}.`;
    }
    if (state !== last) { log(state); last = state; }
    if (now() >= deadline) throw new Error(`Gave up after ${Math.round(options.timeoutMs / 1000)} s. ${state}`);
    await sleep(options.intervalMs ?? 2000);
  }
}

export class SchemaAheadError extends Error {
  constructor(message: string) { super(message); this.name = "SchemaAheadError"; }
}
