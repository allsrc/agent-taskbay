import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "../../domain/persistence-model";
import { eventDigest } from "../../application/services/event-identity";
import { reduceTaskLedger } from "../../application/services/versioned-task-projection";
import { createProjectionRebuilder } from "../../runtime/projection-rebuild";
import { createTaskObserver } from "../../runtime/task-persistence";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { systemActor } from "../../application/ports/actor";
import type { DatabaseConfig } from "./config";
import { ProjectionMarkEntity, TaskProjectionEntity } from "./entities";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories, MikroOrmTaskEventRepository } from "./repositories";
import { SystemAccess } from "../../application/services/access-policy";

/** What Taskbay itself sees: every task. */
const everything = new SystemAccess(systemActor("ingestion"));

const said = (id: string, text = id, role = "ROLE_AGENT"): JsonValue =>
  ({ statusUpdate: { taskId: "remote", contextId: "context", status: { state: "TASK_STATE_WORKING", message: { messageId: id, role, parts: [{ text }] } } } });
const chunk = (text: string): JsonValue =>
  ({ artifactUpdate: { taskId: "remote", contextId: "context", append: true, artifact: { artifactId: "report", parts: [{ text }] } } });

afterEach(() => vi.restoreAllMocks());

// One event costs what it touches: the ledger is replayed only when the saved state cannot be used, and the result is always the replay's.
async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const agent = await new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning")).add("https://incremental.example.test/card");
    const ports = () => createPersistenceRepositories(orm.em.fork(), everything);
    const org = (await ports().organizations.findBySlug("local"))!;
    const observe = createTaskObserver({ organizationId: org.id, agentId: agent.id, tenant: "", sessionId: randomUUID(), requestId: randomUUID(), source: "stream" }, { orm, store });
    const { localId } = await observe(said("m1"));
    const stored = async () => (await ports().tasks.findById(org.id, localId))!;
    const state = async () => (await orm.em.fork().findOneOrFail(TaskProjectionEntity, { taskId: localId })).stateJson as { v: number; sequence: number } | null;
    const setState = (value: JsonValue) => orm.em.fork().nativeUpdate(TaskProjectionEntity, { taskId: localId }, { stateJson: value });
    /** Observes one event, then compares what is stored with a full replay. Answers whether the event itself needed one. */
    const replays = async (event: JsonValue) => {
      const spy = vi.spyOn(MikroOrmTaskEventRepository.prototype, "findByTaskId");
      await observe(event);
      const count = spy.mock.calls.length;
      spy.mockRestore();
      const ledger = await ports().taskEvents.findByTaskId(org.id, localId);
      const task = await stored();
      expect(task.contentJson).toEqual(reduceTaskLedger(task, (task.contentJson as { agentName: string }).agentName, ledger));
      expect((await state())!.sequence).toBe(Math.max(...ledger.map((row) => row.sequence!)));
      return count > 0;
    };
    const versions = async () => Object.fromEntries((await orm.em.getConnection().execute<{ id: string; version: string }[]>(
      "select remote_message_id as id, xmin::text as version from message_projections where task_id = ?", [localId])).map((row: { id: string; version: string }) => [row.id, row.version]));

    // Ordinary events never read the ledger again, and leave the rows they do not name alone.
    for (const event of [said("m2"), said("m0", " ", "ROLE_USER"), said("m3", "Plan the trip", "ROLE_USER"), chunk("a"), chunk("a"), chunk("b")]) expect(await replays(event)).toBe(false);
    const before = await versions();
    expect(await replays(said("m2", "corrected"))).toBe(false);
    expect(await replays(said("m4"))).toBe(false);
    const after = await versions();
    expect(Object.keys(after).sort()).toEqual(["m0", "m1", "m2", "m3", "m4"]);
    expect(after).toMatchObject({ m1: before.m1, m3: before.m3 });
    expect(after.m2).not.toBe(before.m2);
    expect((await stored()).title).toBe("Plan the trip");

    // A duplicate changes nothing at all.
    const version = (await stored()).version;
    const again = createTaskObserver({ organizationId: org.id, agentId: agent.id, tenant: "", sessionId: randomUUID(), requestId: randomUUID(), source: "stream" }, { orm, store, sourceKey: "fixed", stableSourceIdentity: true });
    await again(said("m5"));
    await again(said("m5"));
    expect((await stored()).version).toBe(version + 1);

    // No state (a task from before the upgrade, or one written by an older instance), or a state of another version: one replay saves a new one.
    for (const missing of [null, { ...(await state())!, v: 0 }]) {
      await setState(missing as JsonValue);
      expect(await replays(chunk(`after ${missing === null ? "none" : "old"}`))).toBe(true);
      expect(await replays(chunk("next"))).toBe(false);
    }
    // So does a message that changes its author, because the title and the current turn can hang on it.
    expect(await replays(said("m3", "It was the agent", "ROLE_AGENT"))).toBe(true);
    expect(await replays(said("m6"))).toBe(false);

    // Ledger rows the state has not seen are applied first; too many of them are replayed instead.
    const append = async (count: number, label: string) => {
      const events = ports().taskEvents;
      for (let index = 0; index < count; index += 1) {
        const event = said(`${label}-${index}`);
        await events.appendIfAbsent({ id: randomUUID(), organizationId: org.id, agentId: agent.id, taskId: localId, source: "webhook", sourceKey: `${label}-${index}`, eventKind: "statusUpdate",
          receivedAt: new Date(), remoteTimestamp: null, payloadDigest: eventDigest(event), payloadJson: { event, projectionContext: { turnId: "no-user" } }, sessionId: null, requestId: null, traceId: null, projectionVersion: 2 });
      }
    };
    await append(3, "few");
    expect(await replays(said("m7"))).toBe(false);
    await append(101, "many");
    expect(await replays(said("m8"))).toBe(true);

    // A rebuild leaves no state and no old marks behind; the next event starts from the rebuilt ledger.
    await createProjectionRebuilder({ orm, store }).rebuild(org.id, localId);
    expect(await state()).toBeNull();
    expect(await orm.em.fork().count(ProjectionMarkEntity, { taskId: localId })).toBe(0);
    expect(await replays(chunk("after rebuild"))).toBe(true);
    expect(await replays(chunk("and on"))).toBe(false);
  } finally { await orm.close(true); }
}

async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "taskbay-incremental-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

describe("incremental projection", () => {
  it("applies one event to the saved state and falls back to a replay", async () => {
    await temporary((directory) => contract({ profile: "pglite", dataDir: join(directory, "pglite") }, directory));
  });
});

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("PostgreSQL incremental projection", () => {
  it("passes the same contract", async () => {
    await temporary((directory) => contract({ profile: "postgresql", url: postgresUrl! }, directory));
  });
});
