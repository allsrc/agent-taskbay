import { randomUUID } from "node:crypto";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DatabaseConfig } from "./config";
import type { ArtifactStore } from "../../application/ports/artifact-store";
import type { JsonValue } from "../../domain/persistence-model";
import { createDatabaseOrm } from "./orm";
import { provisionIdentity } from "./identity-repository";
import { createPersistenceRepositories } from "./repositories";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { personActor, systemActor } from "../../application/ports/actor";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { describeObject } from "../blob/object-identity";
import { acceptCommand } from "../../runtime/commands";
import { createArtifactCleaner } from "../../runtime/maintenance";
import { createProjectionRebuilder } from "../../runtime/projection-rebuild";
import { createTaskObserver } from "../../runtime/task-persistence";

const DAY_MS = 24 * 60 * 60_000;
const file = (id: string, content: string): JsonValue => ({ task: { id, contextId: "context", status: { state: "TASK_STATE_WORKING" },
  artifacts: [{ artifactId: "file", parts: [{ raw: Buffer.from(content).toString("base64"), mediaType: "text/plain" }] }] } });

async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const sql = <T = unknown>(text: string, values: unknown[] = []) => orm.em.getConnection().execute(text, values) as Promise<T[]>;
    const agent = await new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning")).add("https://files.example.test/card");
    const org = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!.id;
    const admin = personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject: "admin", organizationId: org, displayName: "Admin", role: "admin" }), "web");
    const digestOf = (content: string) => describeObject(org, Buffer.from(content)).digest;
    const using = (changes: Partial<ArtifactStore>): ArtifactStore => Object.assign(Object.create(store) as ArtifactStore, changes);
    const observe = (event: JsonValue, target: ArtifactStore = store) => createTaskObserver({ organizationId: org, agentId: agent.id, sessionId: randomUUID(), requestId: randomUUID() }, { orm, store: target })(event);
    const clean = (options: { apply?: boolean; listNow?: boolean; store?: ArtifactStore } = {}) =>
      createArtifactCleaner({ orm, store: options.store ?? store }).run({ apply: options.apply ?? true, listNow: options.listNow ?? true });
    const refs = () => sql("select kind, owner_id, digest from object_refs order by kind, owner_id, digest");
    const exists = async (content: string) => await store.get(org, digestOf(content)) !== undefined;
    const age = async (digest: string, days = 2) => { const at = new Date(Date.now() - days * DAY_MS); await utimes(join(directory, "objects", org, digest), at, at); };
    const ageAll = async () => { for await (const item of store.list(org)) await age(item.digest); };
    const drop = (content: string, taskId?: string) => sql(`delete from object_refs where digest = ?${taskId ? " and owner_id = ?" : ""}`, [digestOf(content), ...(taskId ? [taskId] : [])]);

    // Every writer records its files in the transaction that names them.
    const one = await observe(file("one", "shared"));
    const two = await observe(file("two", "shared"));
    const command = await acceptCommand(admin, agent.id, { text: "hello" }, "first", { orm, store });
    const files = async () => { const names: string[] = []; for await (const item of store.list(org)) names.push(item.digest); return names.sort(); };
    const before = await files();
    await acceptCommand(admin, agent.id, { text: "hello" }, "first", { orm, store });
    expect(await files()).toEqual(before); // a repeat stores nothing
    await store.put(org, Buffer.from("lost a race")); // two requests with one key at the same moment both store; one payload is used
    const recorded = await refs();
    expect(recorded).toHaveLength(5);
    expect(recorded).toEqual(expect.arrayContaining([
      { kind: "artifact", owner_id: one.localId, digest: digestOf("shared") }, { kind: "artifact", owner_id: two.localId, digest: digestOf("shared") },
      expect.objectContaining({ kind: "original_event", owner_id: one.localId }), expect.objectContaining({ kind: "original_event", owner_id: two.localId }),
      { kind: "command_payload", owner_id: command.id, digest: command.payloadObjectKey.split("/")[1] },
    ]));

    // Rows from before the catalog give the same result, also for a task that has no `artifact_access` row.
    await sql("delete from object_refs"); await sql("delete from stored_objects"); await sql("delete from object_catalogs");
    await sql("delete from artifact_access where task_id = ?", [one.localId]);
    await ageAll();
    expect(await clean({ apply: false })).toEqual({ unused: 1, deleted: 0, listed: true });
    expect(await refs()).toEqual(recorded);
    expect(await clean()).toEqual({ unused: 1, deleted: 1, listed: true });
    expect(await exists("shared")).toBe(true);
    expect(await store.get(org, command.payloadObjectKey.split("/")[1])).toBeDefined();
    await createProjectionRebuilder({ orm, store }).rebuild(org, one.localId);
    expect(await refs()).toEqual(recorded);

    // A file nobody recorded is kept while its transaction may still be running, and without a listing it is not looked for.
    await store.put(org, Buffer.from("left behind"));
    expect(await clean()).toMatchObject({ unused: 0, deleted: 0 });
    await age(digestOf("left behind"));
    expect(await clean({ listNow: false })).toEqual({ unused: 0, deleted: 0, listed: false });
    expect(await clean()).toMatchObject({ deleted: 1 });
    expect(await exists("left behind")).toBe(false);

    // An instance on the previous release saves rows without recording their files.
    const old = await observe(file("old", "from the previous release"));
    await sql("delete from object_refs where owner_id = ?", [old.localId]);
    await sql("delete from stored_objects o where not exists (select 1 from object_refs r where r.digest = o.digest)");
    await ageAll();
    expect(await clean()).toMatchObject({ unused: 0, deleted: 0 });
    expect(await exists("from the previous release")).toBe(true);
    await drop("from the previous release"); // recorded as stored, but not as used
    expect(await clean({ listNow: false })).toMatchObject({ unused: 0, deleted: 0 });
    expect(await exists("from the previous release")).toBe(true);

    // A shared file goes with its last use. The rows naming it go too, as they would in a purge.
    const forget = async (taskId: string) => {
      await sql("update task_events set payload_json = '{}' where task_id = ?", [taskId]);
      await sql("delete from artifact_access where task_id = ?", [taskId]);
      await sql("delete from object_refs where owner_id = ?", [taskId]);
    };
    await forget(one.localId);
    expect(await clean({ listNow: false })).toMatchObject({ deleted: 1 }); // its original event
    expect(await exists("shared")).toBe(true);
    await forget(two.localId);
    expect(await clean({ listNow: false })).toMatchObject({ deleted: 2 });
    expect(await exists("shared")).toBe(false);
    await observe(file("three", "shared"));
    expect(await exists("shared")).toBe(true);

    // Cleanup deletes a leftover file after a writer uploaded the same content and before the writer records it.
    let cleaned = false;
    await observe(file("late", "reused"), using({ put: async (organization, bytes) => {
      const saved = await store.put(organization, bytes);
      if (!cleaned && saved.digest === digestOf("reused")) {
        cleaned = true;
        await age(saved.digest);
        expect(await clean()).toMatchObject({ deleted: 1 });
        expect(await exists("reused")).toBe(false);
      }
      return saved;
    } }));
    expect(cleaned).toBe(true);
    expect(await exists("reused")).toBe(true);
    await ageAll();
    expect(await clean()).toMatchObject({ unused: 0, deleted: 0 });

    // Cleanup stops after deleting the bytes: a writer stores them again, and the next pass finishes the rest.
    for (const content of ["crash", "crash and reuse"]) { await store.put(org, Buffer.from(content)); await age(digestOf(content)); }
    const crash = using({ delete: async (organization, digest) => { await store.delete(organization, digest); throw new Error("stopped"); } });
    await expect(clean({ store: crash })).rejects.toThrow("stopped");
    await observe(file("after crash", "crash and reuse"));
    await clean({ listNow: false });
    expect(await exists("crash and reuse")).toBe(true);
    expect(await exists("crash")).toBe(false);
    expect(await sql("select 1 from stored_objects where status = 'deleting'")).toHaveLength(0);

    if (config.profile === "postgresql") {
      const waiting = async () => { while (!(await sql("select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()")).length) await new Promise((resolve) => setTimeout(resolve, 10)); };
      // Work started inside a transaction joins it, so each rival is created outside and only released from there.
      const rival = <T>(work: () => Promise<T>) => {
        let start!: () => void;
        const done = new Promise<void>((resolve) => { start = resolve; }).then(work);
        return { done, start: async () => { start(); await waiting(); } };
      };
      // A writer that arrives during the deletion waits for it, then stores the file again.
      await store.put(org, Buffer.from("race")); await age(digestOf("race"));
      const writer = rival(() => observe(file("during", "race")));
      expect(await clean({ store: using({ delete: async (organization, digest) => { await writer.start(); await store.delete(organization, digest); } }) })).toMatchObject({ deleted: 1 });
      await writer.done;
      expect(await exists("race")).toBe(true);
      // Cleanup that arrives while a writer is about to commit waits for it, then sees the use.
      await forget((await observe(file("during", "race"))).localId);
      const cleanup = rival(() => clean({ listNow: false }));
      await createTaskObserver({ organizationId: org, agentId: agent.id, sessionId: "s", requestId: "r" }, { orm, store, onObserved: cleanup.start })(file("before", "race"));
      expect(await cleanup.done).toMatchObject({ deleted: 1 }); // the original event of the forgotten task
      expect(await exists("race")).toBe(true);
    }

    // Finished deliveries go after 7 days, failed ones after 30; anything still to do stays.
    await sql("delete from outbox_messages");
    const add = (status: string, days: number) => sql(`insert into outbox_messages (id, organization_id, topic, aggregate_type, aggregate_id, payload_json, available_at, attempts, status, created_at) values (?, ?, ?, 'x', ?, '{}', ?, 1, ?, now())`,
      [randomUUID(), org, `${status} ${days}`, randomUUID(), new Date(Date.now() - days * DAY_MS), status]);
    for (const status of ["processed", "failed", "pending", "processing"]) for (const days of [6, 8, 31]) await add(status, days);
    expect(await createArtifactCleaner({ orm, store }).deliveries()).toBe(3);
    expect((await sql<{ topic: string }>("select topic from outbox_messages order by topic")).map((row) => row.topic)).toEqual(
      ["failed 6", "failed 8", "pending 31", "pending 6", "pending 8", "processed 6", "processing 31", "processing 6", "processing 8"]);
  } finally { await orm.close(true); }
}

const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
describe("file catalog and cleanup", () => {
  const run = async (config: (directory: string) => DatabaseConfig) => {
    const directory = await mkdtemp(join(tmpdir(), "a2a-catalog-"));
    try { await contract(config(directory), directory); } finally { await rm(directory, { recursive: true, force: true }); }
  };
  it("deletes only files nothing uses in PGlite", () => run((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })), 60_000);
  it.skipIf(!postgresUrl)("deletes only files nothing uses in PostgreSQL", () => run(() => ({ profile: "postgresql", url: postgresUrl! })), 60_000);
});
