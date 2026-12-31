import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { databaseFamilies, ormQuery } from "../../runtime/metrics";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";

async function gaugesAgainst(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  try {
    await orm.migrator.up();
    const connection = orm.em.getConnection();
    const organizationId = randomUUID();
    await connection.execute("insert into organizations (id, slug, name, created_at, updated_at) values (?, ?, 'Metrics', now(), now())", [organizationId, `metrics-${organizationId}`]);
    const outbox = (status: string, availableAt: string) => connection.execute(
      "insert into outbox_messages (id, organization_id, topic, aggregate_type, aggregate_id, payload_json, available_at, attempts, status, created_at) values (?, ?, 'metrics.test', 'task', ?, '{}', ?, 0, ?, now())",
      [randomUUID(), organizationId, randomUUID(), availableAt, status]);
    const before = Object.fromEntries((await databaseFamilies(ormQuery(orm))).map((family) => [family.name, family.samples]));
    const now = Date.now();
    await outbox("pending", new Date(now - 120_000).toISOString());
    await outbox("pending", new Date(now + 3_600_000).toISOString());
    await outbox("processed", new Date(now - 60_000).toISOString());
    const families = Object.fromEntries((await databaseFamilies(ormQuery(orm), now)).map((family) => [family.name, family.samples]));
    const count = (samples: typeof families[string], status: string) => samples.find((sample) => sample.labels?.status === status)?.value ?? 0;
    expect(count(families.taskbay_outbox_messages, "pending") - count(before.taskbay_outbox_messages, "pending")).toBe(2);
    expect(count(families.taskbay_outbox_messages, "processed") - count(before.taskbay_outbox_messages, "processed")).toBe(1);
    // Only due messages count as waiting; the one available in an hour does not.
    expect(families.taskbay_oldest_pending_outbox_age_seconds[0].value).toBeGreaterThanOrEqual(119);
    for (const name of ["taskbay_commands", "taskbay_decision_requests", "taskbay_decision_executions", "taskbay_oldest_pending_command_age_seconds", "taskbay_streams_waiting"])
      expect(families[name], name).toBeDefined();
  } finally {
    await orm.close(true);
  }
}

describe("metrics gauges against PGlite", () => {
  it("count work by status and age the oldest due outbox message", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "agent-taskbay-metrics-"));
    try {
      await gaugesAgainst({ profile: "pglite", dataDir });
    } finally {
      await rm(dataDir, { force: true, recursive: true });
    }
  });
});

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");

(postgresUrl ? describe : describe.skip)("metrics gauges against PostgreSQL", () => {
  it("count work by status and age the oldest due outbox message", async () => {
    await gaugesAgainst({ profile: "postgresql", url: postgresUrl! });
  });
});
