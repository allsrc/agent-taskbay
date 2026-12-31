import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FilesystemArtifactStore } from "../adapters/blob/filesystem-artifact-store";
import { DatabaseAgentRegistry } from "../adapters/db/agent-registry";
import type { DatabaseConfig } from "../adapters/db/config";
import { bootstrapDefaultLocalOrganization } from "../adapters/db/default-organization";
import { SubscriptionEntity } from "../adapters/db/entities";
import { createDatabaseOrm } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { systemActor } from "../application/ports/actor";
import type { A2ASubscriptionGateway } from "../application/ports/subscriptions";
import { databaseFamilies, ormQuery } from "../runtime/metrics";
import { createSubscriptionWorker } from "../runtime/subscriptions";
import { createTaskObserver } from "../runtime/task-persistence";
import { startSubscriptionLoop } from "./subscription-loop";

const TASKS = 40;

async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const org = await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations);
    const agent = await new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning")).add("https://streams.example.test/card");
    for (let index = 0; index < TASKS; index++)
      await createTaskObserver({ organizationId: org.id, agentId: agent.id, sessionId: randomUUID(), requestId: randomUUID() }, { orm, store })({ task: { id: `task-${index}`, status: { state: "TASK_STATE_WORKING" } } });

    // A quiet agent: every stream opens and then says nothing until it is closed.
    const open = new Set<string>();
    const gateway: A2ASubscriptionGateway = { subscribe: async (_agent, task, signal) => {
      open.add(task.remoteTaskId!);
      return { metadata: { protocolVersion: "1.0", transport: "JSONRPC", negotiatedExtensions: [] },
        events: (async function* () { if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })); open.delete(task.remoteTaskId!); })() };
    } };
    const waiting = async () => (await databaseFamilies(ormQuery(orm))).find((family) => family.name === "taskbay_streams_waiting")!.samples[0]!.value;
    const start = (size: number) => startSubscriptionLoop(size, createSubscriptionWorker({ orm, store, gateway }));
    expect(await waiting()).toBe(TASKS);

    let stop = start(8);
    await vi.waitFor(() => expect(open.size).toBe(8), 20_000);
    expect(await waiting()).toBe(TASKS - 8);
    await stop();
    expect(open.size).toBe(0);
    // Stopping hands every stream back at once, for the next worker.
    expect(await orm.em.fork().count(SubscriptionEntity, { status: "pending", availableAt: { $lte: new Date() } })).toBe(TASKS);

    stop = start(TASKS);
    await vi.waitFor(() => expect(open.size).toBe(TASKS), 20_000);
    expect(await waiting()).toBe(0);
    await stop();
  } finally { await orm.close(true); }
}

async function temporary(config: (directory: string) => DatabaseConfig) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-streams-"));
  try { await contract(config(directory), directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
describe("stream slots, on PGlite", () => {
  it("opens a stream for every active task when there are slots, and counts the ones that wait", () => temporary((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })), 90_000);
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("stream slots, on PostgreSQL", () => {
  it("opens a stream for every active task when there are slots, and counts the ones that wait", () => temporary(() => ({ profile: "postgresql", url: postgresUrl! })), 90_000);
});
