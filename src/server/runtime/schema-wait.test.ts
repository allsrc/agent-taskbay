import { describe, expect, it, vi } from "vitest";
import { DB_SCHEMA_VERSION } from "../adapters/db/schema-version";
import { SchemaAheadError, waitForSchema } from "./schema-wait";

const names = (version: number) => Array.from({ length: version }, (_, i) => `Migration${String(i + 1).padStart(4, "0")}_Step`);

function clock() {
  let time = 0;
  return { now: () => time, sleep: async (ms: number) => { time += ms; } };
}

describe("waiting for the schema", () => {
  it("returns once the migration has reached this release's version", async () => {
    const answers = [Promise.reject(new Error("connect ECONNREFUSED 10.1.2.3:5432")), Promise.resolve(names(DB_SCHEMA_VERSION - 1)), Promise.resolve(names(DB_SCHEMA_VERSION))];
    answers[0].catch(() => undefined);
    const log = vi.fn();
    await waitForSchema({ ...clock(), log, timeoutMs: 60_000, appliedMigrations: () => answers.shift()! });
    const lines = log.mock.calls.map(([line]) => line);
    expect(lines).toEqual([
      "Waiting for the database: Error.",
      `Waiting for migrations: the database schema is v${DB_SCHEMA_VERSION - 1}; this release needs v${DB_SCHEMA_VERSION}.`,
      `The database schema is v${DB_SCHEMA_VERSION}, as this release needs.`,
    ]);
    expect(lines.join(" ")).not.toContain("10.1.2.3");
  });
  it("fails at once for a newer database", async () => {
    await expect(waitForSchema({ ...clock(), log: () => undefined, timeoutMs: 60_000, appliedMigrations: async () => names(DB_SCHEMA_VERSION + 1) }))
      .rejects.toBeInstanceOf(SchemaAheadError);
  });
  it("gives up after the timeout, saying what it was waiting for", async () => {
    await expect(waitForSchema({ ...clock(), log: () => undefined, timeoutMs: 10_000, appliedMigrations: async () => [] }))
      .rejects.toThrow(`Gave up after 10 s. Waiting for migrations: the database schema is v0; this release needs v${DB_SCHEMA_VERSION}.`);
  });
});
