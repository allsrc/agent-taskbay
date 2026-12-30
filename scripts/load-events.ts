// Measures what one more event costs for a task that already holds many. `npm run test:load`; see docs/contributing/development.md.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseConfig } from "../src/server/adapters/db/config";
import type { JsonValue } from "../src/server/domain/persistence-model";
import { FilesystemArtifactStore } from "../src/server/adapters/blob/filesystem-artifact-store";
import { DatabaseAgentRegistry } from "../src/server/adapters/db/agent-registry";
import { systemActor } from "../src/server/application/ports/actor";
import { TaskEventEntity } from "../src/server/adapters/db/entities";
import { createDatabaseOrm } from "../src/server/adapters/db/orm";
import { createPersistenceRepositories } from "../src/server/adapters/db/repositories";
import { eventDigest } from "../src/server/application/services/event-identity";
import { TASK_PROJECTOR_VERSION } from "../src/server/application/services/versioned-task-projection";
import { createTaskObserver } from "../src/server/runtime/task-persistence";

const SIZES = [100, 1_000, 10_000];
const SAMPLES = 60;
/** The largest task may cost at most this many times the smallest. */
const LIMIT = 2;
const SHAPES: Record<string, (taskId: string, index: number) => JsonValue> = {
  chunks: (taskId, index) => ({ artifactUpdate: { taskId, contextId: "load", append: true, artifact: { artifactId: "report", parts: [{ text: `w${index} ` }] } } }),
  messages: (taskId, index) => ({ statusUpdate: { taskId, contextId: "load", status: { state: "TASK_STATE_WORKING", message: { messageId: `m${index}`, role: "ROLE_AGENT", parts: [{ text: `Step ${index}` }] } } } }),
};

const url = process.env.A2A_TEST_POSTGRES_URL;
// The script drops and recreates the schema, so it only ever runs against a database that is named as a test database.
if (url && !decodeURIComponent(new URL(url).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
const directory = await mkdtemp(join(tmpdir(), "taskbay-load-"));
const config: DatabaseConfig = url ? { profile: "postgresql", url } : { profile: "pglite", dataDir: join(directory, "pglite") };
const orm = await createDatabaseOrm(config);
let failed = false;
try {
  if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
  await orm.migrator.up();
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  const agent = await new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning")).add("https://load.example.test/card");
  const organization = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!;
  const rows: Array<Record<string, string | number>> = [];
  for (const [shape, event] of Object.entries(SHAPES)) {
    const medians: number[] = [];
    for (const size of SIZES) {
      const remote = `${shape}-${size}`;
      const observe = createTaskObserver({ organizationId: organization.id, agentId: agent.id, tenant: "", sessionId: randomUUID(), requestId: randomUUID(), source: "stream" }, { orm, store });
      const { localId } = await observe(event(remote, 0));
      // The history goes straight into the ledger. The next event replays it once, as it does for a task from before saved state.
      for (let first = 1; first < size; first += 500) await orm.em.fork().insertMany(TaskEventEntity, Array.from({ length: Math.min(500, size - first) }, (_, offset) => {
        const value = event(remote, first + offset);
        return { id: randomUUID(), organizationId: organization.id, agentId: agent.id, taskId: localId, source: "stream" as const, sourceKey: `load:${first + offset}`, eventKind: Object.keys(value as object)[0],
          receivedAt: new Date(), remoteTimestamp: null, payloadDigest: eventDigest(value), payloadJson: { event: value, projectionContext: { turnId: "no-user" } }, sessionId: null, requestId: null, traceId: null, projectionVersion: TASK_PROJECTOR_VERSION };
      }));
      await orm.em.getConnection().execute("analyze");
      const time = async (index: number) => { const start = performance.now(); await observe(event(remote, index)); return performance.now() - start; };
      const replay = await time(size);
      for (let index = 1; index <= 10; index += 1) await time(size + index);
      const samples: number[] = [];
      for (let index = 11; index <= 10 + SAMPLES; index += 1) samples.push(await time(size + index));
      samples.sort((a, b) => a - b);
      medians.push(samples[SAMPLES / 2]);
      rows.push({ shape, "stored events": size, "one full replay, ms": replay.toFixed(1), "median, ms": samples[SAMPLES / 2].toFixed(1), "95th percentile, ms": samples[Math.floor(SAMPLES * 0.95)].toFixed(1) });
    }
    const ratio = medians.at(-1)! / medians[0];
    if (ratio > LIMIT) failed = true;
    console.log(`${shape}: at ${SIZES.at(-1)} stored events one more costs ${ratio.toFixed(2)} times what it costs at ${SIZES[0]} (limit ${LIMIT}).`);
  }
  console.log(`Database: ${config.profile}`);
  console.table(rows);
} finally {
  await orm.close(true);
  await rm(directory, { recursive: true, force: true });
}
if (failed) { console.error("One event costs more for a long task than for a short one."); process.exitCode = 1; }
