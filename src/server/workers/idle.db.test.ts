import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeDatabaseOrm, getDatabaseOrm } from "../adapters/db/orm";
import { resetNotificationChannelForTests } from "../runtime/notification-delivery";
import { loopHeartbeats } from "../runtime/worker-report";
import { startWorkerLoops } from "./registry";

const directories: string[] = [];
afterEach(async () => {
  await closeDatabaseOrm(); vi.unstubAllEnvs(); resetNotificationChannelForTests();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
/** The loops as a process starts them: from its environment, on the shared database. */
async function environment(extra: Record<string, string> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-idle-"));
  directories.push(directory);
  const settings = { A2A_DATABASE_PROFILE: "pglite", A2A_PGLITE_DATA_DIR: join(directory, "db"), A2A_ARTIFACT_DATA_DIR: join(directory, "artifacts"), A2A_DATA_DIR: directory, A2A_AUTO_MIGRATE: "true",
    A2A_REGISTERED_AGENTS: "", A2A_PUSH_CALLBACK_ORIGIN: "", A2A_STREAM_CONCURRENCY: "", A2A_COMMAND_CONCURRENCY: "", A2A_DECISION_SWEEP_MS: "",
    A2A_NOTIFY_WEBHOOK_URL: "http://127.0.0.1:9/hook", A2A_NOTIFY_WEBHOOK_SECRET: "s".repeat(40), ...extra };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  resetNotificationChannelForTests();
  return getDatabaseOrm();
}
const running = () => loopHeartbeats().map((beat) => beat.label);

it("asks the database little when there is nothing to do, whatever the number of stream slots", async () => {
  const orm = await environment({ A2A_STREAM_CONCURRENCY: "64" });
  const stop = startWorkerLoops();
  expect(startWorkerLoops()).toBe(stop); // One set of loops per process.
  expect(running()).toEqual(["commands", "decisions", "delivery", "freshness", "maintenance", "notifications", "reconciliation", "subscriptions"]);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2500)); // The waits have grown to their maximum.
    const logged = vi.spyOn(orm.em.getConnection() as unknown as { logQuery(query: string): void }, "logQuery");
    await new Promise((resolve) => setTimeout(resolve, 5000));
    const transactions = logged.mock.calls.filter(([query]) => /^\s*begin/i.test(query)).length;
    logged.mockRestore();
    expect(transactions).toBeGreaterThan(5); // They are running.
    expect(transactions / 5).toBeLessThan(20);
  } finally { await stop(); }
  expect(running()).toEqual([]);
}, 60_000);

it.each(["", "webhook"])("asks nothing about channels that reach people where the operator allows %j", async (allowed) => {
  const orm = await environment({ A2A_CHANNELS: allowed, A2A_AUTH_ORIGIN: "http://localhost:3002", A2A_VAULT_KEYS: JSON.stringify({ k: "ab".repeat(32) }), A2A_VAULT_ACTIVE_KEY: "k" });
  const logged = vi.spyOn(orm.em.getConnection() as unknown as { logQuery(query: string): void }, "logQuery"), stop = startWorkerLoops();
  try {
    expect(running()).toEqual(["commands", "decisions", "delivery", "freshness", "maintenance", "notifications", "reconciliation", "subscriptions"]);
    await new Promise((resolve) => setTimeout(resolve, 2500));
  } finally { await stop(); }
  const asked = logged.mock.calls.map(([query]) => query); logged.mockRestore();
  expect(asked.length).toBeGreaterThan(20); expect(asked.filter((query) => /channel/i.test(query))).toEqual([]);
}, 60_000);

it("starts all loops or none", async () => {
  await environment({ A2A_PUSH_CALLBACK_ORIGIN: "https://taskbay.example.test", A2A_PUSH_SIGNING_KEY: "short" });
  expect(() => startWorkerLoops()).toThrow("A2A_PUSH_SIGNING_KEY must contain 64 hexadecimal characters.");
  await vi.waitFor(() => expect(running()).toEqual([]), 5000);
}, 60_000);
