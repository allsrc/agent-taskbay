import type { MikroORM } from "@mikro-orm/core";

import { loadAuthConfig } from "../adapters/auth/config";
import { loadDatabaseConfig } from "../adapters/db/config";
import { getDatabaseOrm } from "../adapters/db/orm";
import { DB_SCHEMA_VERSION, schemaVersionOf } from "../adapters/db/schema-version";
import { artifactStore, loadArtifactStoreConfig } from "./artifact-store";
import { loadDeploymentProfile } from "./deployment";
import { taskDiscoveryCap } from "./runtime-config";

export type CheckResult = "ok" | "failed";
export type SchemaResult = "ok" | "behind" | "ahead" | "unknown";

export type Readiness = {
  status: "ready" | "not_ready";
  checks: { configuration: CheckResult; database: CheckResult; schema: SchemaResult; artifacts: CheckResult };
};

export type ReadinessProbes = {
  /** Throws when the configuration cannot serve requests. */
  configuration(): void;
  /** Resolves to the names of the applied migrations; rejects when the database cannot be reached. */
  appliedMigrations(): Promise<string[]>;
  /** Rejects when the artifact store cannot be reached. */
  artifactStore(): Promise<void>;
  timeoutMs?: number;
  log?: (message: string) => void;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Ready means this process can serve requests now: its configuration loads, the database and the artifact store answer, and the
 * database schema is the one this release needs. A schema behind this release (migrations not applied) or ahead of it (a downgrade) is not ready.
 * The result names each check but carries no error text: the endpoint is unauthenticated. Reasons go to the server log.
 */
export async function checkReadiness(probes: ReadinessProbes): Promise<Readiness> {
  const log = probes.log ?? ((message: string) => console.warn(`[agent-taskbay] readiness: ${message}`));
  const checks: Readiness["checks"] = { configuration: "ok", database: "ok", schema: "unknown", artifacts: "ok" };
  try {
    probes.configuration();
  } catch (error) {
    checks.configuration = "failed";
    log(`configuration: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (checks.configuration === "ok") {
    const artifacts = withTimeout(probes.artifactStore(), probes.timeoutMs ?? 3000).catch((error) => {
      checks.artifacts = "failed";
      log(`artifact store: ${error instanceof Error ? error.message : String(error)}`);
    });
    try {
      const applied = await withTimeout(probes.appliedMigrations(), probes.timeoutMs ?? 3000);
      const version = schemaVersionOf(applied) ?? 0;
      checks.schema = version === DB_SCHEMA_VERSION ? "ok" : version < DB_SCHEMA_VERSION ? "behind" : "ahead";
      if (checks.schema !== "ok") log(`database schema is v${version}; this release needs v${DB_SCHEMA_VERSION}`);
    } catch (error) {
      checks.database = "failed";
      log(`database: ${error instanceof Error ? error.message : String(error)}`);
    }
    await artifacts;
  } else {
    checks.database = "failed";
    checks.artifacts = "failed";
  }
  const ready = checks.configuration === "ok" && checks.database === "ok" && checks.schema === "ok" && checks.artifacts === "ok";
  return { status: ready ? "ready" : "not_ready", checks };
}

/** The applied migrations. A database with no migrations table yet (nothing applied) gives an empty list, which reads as "behind". */
export async function appliedMigrationNames(orm: MikroORM): Promise<string[]> {
  const connection = orm.em.getConnection();
  const [table] = (await connection.execute("select to_regclass('agent_taskbay_migrations')::text as present")) as { present: string | null }[];
  if (!table?.present) return [];
  const rows = (await connection.execute("select name from agent_taskbay_migrations order by id")) as { name: string }[];
  return rows.map((row) => row.name);
}

export const runtimeReadinessProbes: ReadinessProbes = {
  configuration() {
    loadDeploymentProfile();
    loadDatabaseConfig();
    loadAuthConfig();
    taskDiscoveryCap();
    loadArtifactStoreConfig();
  },
  async appliedMigrations() {
    return appliedMigrationNames(await getDatabaseOrm());
  },
  artifactStore: () => artifactStore.check(),
};

type HealthGlobal = typeof globalThis & { __agentTaskbayReadiness?: { at: number; result: Promise<Readiness> } };
const healthGlobal = globalThis as HealthGlobal;

/** Probes run at most once a second per process, however often the endpoint is called. */
export function cachedReadiness(probes: ReadinessProbes = runtimeReadinessProbes, now = Date.now(), maxAgeMs = 1000): Promise<Readiness> {
  const cached = healthGlobal.__agentTaskbayReadiness;
  if (cached && now - cached.at < maxAgeMs) return cached.result;
  const result = checkReadiness(probes);
  healthGlobal.__agentTaskbayReadiness = { at: now, result };
  return result;
}
