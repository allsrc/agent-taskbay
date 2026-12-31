import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DatabaseConfig } from "./config";
import type { A2AReconciliationGateway } from "../../application/ports/reconciliation";
import { FINAL_READ_ATTEMPTS, ListTasksUnsupported } from "../../application/ports/reconciliation";
import { reduceTaskLedger } from "../../application/services/versioned-task-projection";
import type { JsonValue } from "../../domain/persistence-model";
import type { DurableTaskView } from "../../../shared/task-types";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { systemActor } from "../../application/ports/actor";
import { SubscriptionEntity, SyncCursorEntity } from "./entities";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { createTaskObserver } from "../../runtime/task-persistence";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { createSubscriptionWorker } from "../../runtime/subscriptions";
import { SystemAccess } from "../../application/services/access-policy";

/** What Taskbay itself sees: every task. */
const everything = new SystemAccess(systemActor("ingestion"));

const chunk = (id: string, text: string): JsonValue =>
  ({ artifactUpdate: { taskId: id, contextId: "context", append: true, artifact: { artifactId: "a", parts: [{ text }] } } });
const task = (id: string, state: string, artifacts?: JsonValue[]): JsonValue =>
  ({ task: { id, contextId: "context", status: { state }, ...(artifacts ? { artifacts } : {}) } });
const artifact = (text: string): JsonValue => ({ artifactId: "a", parts: [{ text }] });
const done = (id: string) => task(id, "TASK_STATE_COMPLETED");

async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
    const agent = await registry.add("https://chunks.example.test/card");
    const ports = () => createPersistenceRepositories(orm.em.fork(), everything);
    const org = (await ports().organizations.findBySlug("local"))!;
    const stream = (connectionId = randomUUID()) => createTaskObserver({ organizationId: org.id, agentId: agent.id, tenant: "",
      sessionId: randomUUID(), requestId: randomUUID(), source: "stream" }, { orm, store, connectionId });
    const text = async (localId: string) => ((await ports().tasks.findById(org.id, localId))!.contentJson as unknown as DurableTaskView)
      .artifacts.flatMap((item) => item.parts.map((part) => part.value)).join("");
    const cursor = async (localId: string) => (await ports().syncCursors.find(org.id, agent.id, "", localId))!;
    const finalRead = async (localId: string, get: A2AReconciliationGateway["get"]) => {
      await orm.em.fork().nativeUpdate(SyncCursorEntity, {}, { availableAt: new Date(Date.now() + 600_000) });
      await orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: localId }, { availableAt: new Date(0) });
      await createReconciliationWorker({ orm, store, gateway: { get, list: async () => { throw new ListTasksUnsupported(); } } })
        .runOne("final", new AbortController().signal);
    };
    /** A finished task whose artifact was assembled from two identical chunks. */
    const finished = async (id: string) => {
      const observe = stream();
      const view = await observe(chunk(id, "-"));
      await observe(chunk(id, "-"));
      await observe(done(id));
      expect(await text(view.localId)).toBe("--");
      expect(await cursor(view.localId)).toMatchObject({ status: "pending", finalReadRequestedAt: expect.any(Date) });
      return view.localId;
    };

    // A chunk on a new connection is new, even if the same bytes arrived on the previous one.
    const first = stream();
    const view = await first(chunk("resume", "x"));
    const second = stream();
    await second(task("resume", "TASK_STATE_WORKING", [artifact("x")]));
    await second(chunk("resume", "x"));
    expect(await text(view.localId)).toBe("xx");
    await stream()(chunk("resume", "x"));
    expect(await text(view.localId)).toBe("xxx");

    // The subscription worker opens a new connection identity each time.
    const subscribed = await first(task("worker", "TASK_STATE_WORKING"));
    const run = async () => {
      await orm.em.fork().nativeUpdate(SubscriptionEntity, {}, { availableAt: new Date(Date.now() + 600_000) });
      await orm.em.fork().nativeUpdate(SubscriptionEntity, { taskId: subscribed.localId }, { availableAt: new Date(0) });
      await createSubscriptionWorker({ orm, store, gateway: { subscribe: async () => ({
        metadata: { protocolVersion: "1.0", transport: "JSONRPC", negotiatedExtensions: [] },
        events: (async function* () { yield chunk("worker", "y"); })(),
      }) } }).runOne("subscriber", new AbortController().signal);
    };
    await run();
    await run();
    expect(await text(subscribed.localId)).toBe("yy");

    // For an agent marked as replaying, a reopened stream's repeat is recognised. Counting across connections starts
    // when the setting is turned on, so the first chunk after that is still new.
    expect((await ports().agents.findById(org.id, agent.id))!.streamReplaysChunks).toBe(false);
    await ports().agents.setStreamReplaysChunks(org.id, agent.id, true, new Date());
    await run();
    expect(await text(subscribed.localId)).toBe("yyy");
    await run();
    await run();
    expect(await text(subscribed.localId)).toBe("yyy");
    await ports().agents.setStreamReplaysChunks(org.id, agent.id, false, new Date());

    // The final read replaces what was assembled, once, and a late chunk is not appended to it again.
    const replaced = await finished("replaced");
    await finalRead(replaced, async () => task("replaced", "TASK_STATE_COMPLETED", [artifact("---")]));
    expect(await text(replaced)).toBe("---");
    expect(await cursor(replaced)).toMatchObject({ status: "stopped", lastError: null });
    await stream()(chunk("replaced", "-"));
    expect(await text(replaced)).toBe("---");
    expect((await cursor(replaced)).status).toBe("stopped");
    const row = (await ports().tasks.findById(org.id, replaced))!;
    const ledger = await ports().taskEvents.findByTaskId(org.id, replaced);
    expect(reduceTaskLedger(row, "agent", ledger).artifacts).toEqual((row.contentJson as unknown as DurableTaskView).artifacts);

    // Nothing the agent leaves out or returns empty erases what was received.
    for (const [id, artifacts] of [["omitted", undefined], ["none", []], ["empty-parts", [{ artifactId: "a", parts: [] }]],
      ["empty-text", [artifact("")]], ["unrelated", [{ artifactId: "b", parts: [{ text: "" }] }]]] as const) {
      const localId = await finished(id);
      await finalRead(localId, async () => task(id, "TASK_STATE_COMPLETED", artifacts as JsonValue[] | undefined));
      expect(await text(localId), id).toBe("--");
      expect((await cursor(localId)).status, id).toBe("stopped");
    }
    // Only the artifacts the agent returns are replaced.
    const partial = await finished("partial");
    await stream()({ artifactUpdate: { taskId: "partial", contextId: "context", artifact: { artifactId: "b", parts: [{ text: "keep" }] } } });
    await finalRead(partial, async () => task("partial", "TASK_STATE_COMPLETED", [artifact("whole")]));
    expect(await text(partial)).toBe("wholekeep");

    // A failing or lagging agent is retried a bounded number of times, then content is kept as received.
    const failing = await finished("failing");
    for (let attempt = 1; attempt <= FINAL_READ_ATTEMPTS; attempt++) {
      await finalRead(failing, async () => {
        if (attempt % 2) throw new Error("unreachable");
        return task("failing", "TASK_STATE_WORKING", [artifact("stale")]);
      });
      expect((await cursor(failing)).status).toBe(attempt < FINAL_READ_ATTEMPTS ? "pending" : "stopped");
    }
    expect((await cursor(failing)).lastError).toContain("may be incomplete");
    expect(await text(failing)).toBe("--");
    expect((await ports().tasks.findById(org.id, failing))!.state).toBe("TASK_STATE_COMPLETED");

    // A task whose artifacts arrived whole needs no extra read.
    const whole = await stream()(task("whole", "TASK_STATE_COMPLETED", [artifact("done")]));
    expect(await cursor(whole.localId)).toMatchObject({ status: "stopped", finalReadRequestedAt: null });
  } finally { await orm.close(true); }
}

async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "taskbay-chunks-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

describe("artifact chunk continuity", () => {
  it("keeps every chunk across connections and settles finished tasks from the agent", async () => {
    await temporary((directory) => contract({ profile: "pglite", dataDir: join(directory, "pglite") }, directory));
  });
});

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("PostgreSQL artifact chunk continuity", () => {
  it("passes the same contract", async () => {
    await temporary((directory) => contract({ profile: "postgresql", url: postgresUrl! }, directory));
  });
});
