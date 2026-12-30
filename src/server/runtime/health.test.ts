import { describe, expect, it, vi } from "vitest";
import { DB_SCHEMA_VERSION } from "../adapters/db/schema-version";
import { cachedReadiness, checkReadiness, type ReadinessProbes } from "./health";

const current = Array.from({ length: DB_SCHEMA_VERSION }, (_, i) => `Migration${String(i + 1).padStart(4, "0")}_Step`);
const probes = (overrides: Partial<ReadinessProbes> = {}): ReadinessProbes => ({
  configuration: () => undefined, appliedMigrations: async () => current, artifactStore: async () => undefined, log: () => undefined, ...overrides });

describe("readiness", () => {
  it("is ready when configuration loads, the database answers and the schema matches this release", async () => {
    expect(await checkReadiness(probes())).toEqual({ status: "ready", checks: { configuration: "ok", database: "ok", schema: "ok", artifacts: "ok" } });
  });
  it("is not ready with pending migrations or a newer database", async () => {
    expect(await checkReadiness(probes({ appliedMigrations: async () => current.slice(0, -1) })))
      .toEqual({ status: "not_ready", checks: { configuration: "ok", database: "ok", schema: "behind", artifacts: "ok" } });
    expect(await checkReadiness(probes({ appliedMigrations: async () => [] })))
      .toMatchObject({ status: "not_ready", checks: { schema: "behind" } });
    expect(await checkReadiness(probes({ appliedMigrations: async () => [...current, `Migration${String(DB_SCHEMA_VERSION + 1).padStart(4, "0")}_Next`] })))
      .toMatchObject({ status: "not_ready", checks: { schema: "ahead" } });
  });
  it("reports a failed database or configuration without exposing the reason, and logs it", async () => {
    const log = vi.fn();
    const down = await checkReadiness(probes({ log, appliedMigrations: async () => { throw new Error("connect ECONNREFUSED 10.0.0.5:5432"); } }));
    expect(down).toEqual({ status: "not_ready", checks: { configuration: "ok", database: "failed", schema: "unknown", artifacts: "ok" } });
    expect(JSON.stringify(down)).not.toContain("ECONNREFUSED");
    expect(log).toHaveBeenCalledWith("database: connect ECONNREFUSED 10.0.0.5:5432");
    const appliedMigrations = vi.fn(async () => current);
    expect(await checkReadiness(probes({ log, appliedMigrations, configuration: () => { throw new Error("Invalid deployment configuration"); } })))
      .toEqual({ status: "not_ready", checks: { configuration: "failed", database: "failed", schema: "unknown", artifacts: "failed" } });
    expect(appliedMigrations).not.toHaveBeenCalled();
  });
  it("is not ready when the artifact store cannot be reached or does not answer", async () => {
    const log = vi.fn();
    const down = await checkReadiness(probes({ log, artifactStore: async () => { throw new Error("getaddrinfo ENOTFOUND bucket.internal"); } }));
    expect(down).toEqual({ status: "not_ready", checks: { configuration: "ok", database: "ok", schema: "ok", artifacts: "failed" } });
    expect(log).toHaveBeenCalledWith("artifact store: getaddrinfo ENOTFOUND bucket.internal");
    expect((await checkReadiness(probes({ timeoutMs: 20, artifactStore: () => new Promise(() => undefined) }))).checks.artifacts).toBe("failed");
  });
  it("times out a database that does not answer", async () => {
    const hung = await checkReadiness(probes({ timeoutMs: 20, appliedMigrations: () => new Promise(() => undefined) }));
    expect(hung.checks.database).toBe("failed");
  });
  it("probes at most once a second per process", async () => {
    const appliedMigrations = vi.fn(async () => current);
    const once = probes({ appliedMigrations });
    await cachedReadiness(once, 10_000);
    await cachedReadiness(once, 10_500);
    expect(appliedMigrations).toHaveBeenCalledTimes(1);
    await cachedReadiness(once, 11_001);
    expect(appliedMigrations).toHaveBeenCalledTimes(2);
  });
});
