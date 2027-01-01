import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { appliedMigrationNames, checkReadiness } from "../../runtime/health";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";

async function readinessAgainst(config: DatabaseConfig, reset: boolean) {
  const orm = await createDatabaseOrm(config);
  try {
    const ready = () => checkReadiness({ configuration: () => undefined, appliedMigrations: () => appliedMigrationNames(orm), artifactStore: async () => undefined, log: () => undefined });
    if (reset) {
      // A new database has no migrations table: that reads as a schema behind this release, not as a database failure.
      expect(await appliedMigrationNames(orm)).toEqual([]);
      expect(await ready()).toEqual({ status: "not_ready", checks: { configuration: "ok", database: "ok", schema: "behind", artifacts: "ok" } });
      await orm.migrator.up({ to: "Migration0002_TaskDiscovery" });
      expect((await ready()).checks.schema).toBe("behind");
    }
    await orm.migrator.up();
    // A row that was written again lies behind the others in the table.
    await orm.em.getConnection().execute("update agent_taskbay_migrations set name = name where id = (select min(id) from agent_taskbay_migrations)");
    expect(await appliedMigrationNames(orm)).toEqual((await orm.migrator.getExecuted()).map(({ name }) => name));
    expect(await ready()).toEqual({ status: "ready", checks: { configuration: "ok", database: "ok", schema: "ok", artifacts: "ok" } });
  } finally {
    await orm.close(true);
  }
}

describe("readiness against PGlite", () => {
  it("reads the applied schema from a new, a partly migrated and a current database", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "agent-taskbay-health-"));
    try {
      await readinessAgainst({ profile: "pglite", dataDir }, true);
    } finally {
      await rm(dataDir, { force: true, recursive: true });
    }
  });
});

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");

(postgresUrl ? describe : describe.skip)("readiness against PostgreSQL", () => {
  it("reads the applied schema from a migrated database", async () => {
    await readinessAgainst({ profile: "postgresql", url: postgresUrl! }, false);
  });
});
