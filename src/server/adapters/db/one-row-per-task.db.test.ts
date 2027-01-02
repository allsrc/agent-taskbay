import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { RemoteTaskGateway } from "../../application/ports/remote-tasks";
import type { JsonValue } from "../../domain/persistence-model";
import { trackRemoteTask } from "../../runtime/discovery";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";
import { AgentEntity, DecisionRequestEntity, SyncCursorEntity, TaskEntity } from "./entities";
import { createPersistenceRepositories } from "./repositories";

/**
 * A second row of a task would have an approval of its own, which somebody could approve after the first one was rejected. `review-bar` shows
 * that the answer to a message makes none. Here are the other ways in which a task gets stored.
 */
onEachDatabase("a task that is found or tracked", (open, postgres) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => {
    ({ world: w, close } = await open());
    await w.orm.em.fork().nativeUpdate(AgentEntity, { id: w.agentId }, { taskDiscovery: "auto" });
    await w.orm.em.fork().transactional((em) => createPersistenceRepositories(em).syncCursors.startDiscovery(w.org, w.agentId, [""], new Date(), false));
  }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); vi.stubEnv("A2A_TASK_DISCOVERY", "auto"); });
  afterEach(() => w.tidy());

  const rows = async (id: string) => (await w.orm.em.fork().find(TaskEntity, { remoteTaskId: id }, { orderBy: { tenant: "asc" } })).map((row) => row.tenant);
  const requests = (title: string) => w.orm.em.fork().count(DecisionRequestEntity, { title });
  /** Automatic discovery: the worker lists the tasks of the agent, under no tenant. */
  const sweep = async (...events: JsonValue[]) => {
    const em = () => w.orm.em.fork(), timestamp = new Date().toISOString(), list = { agentId: w.agentId, resourceKey: "", tenant: "" };
    const tasks = (events as Array<{ task: { status: object } }>).map(({ task }) => ({ task: { ...task, status: { ...task.status, timestamp } } }) as JsonValue);
    await em().nativeUpdate(SyncCursorEntity, {}, { status: "stopped" }); await em().nativeUpdate(SyncCursorEntity, list, { status: "pending", availableAt: new Date() });
    await createReconciliationWorker({ ...w.options, gateway: { get: async () => { throw new Error("not asked"); }, list: async () => ({ tasks, nextPageToken: "" }) } }).runOne("sweep", new AbortController().signal);
    expect((await em().findOneOrFail(SyncCursorEntity, list)).lastError).toBeNull();
  };
  /** An administrator tracks a task by its ID. */
  const track = (taskId: string, tenant: string, get: () => Promise<JsonValue>, agentId = w.agentId) =>
    trackRemoteTask(w.admin, agentId, { taskId, tenant }, { ...w.options, gateway: { get, list: async () => { throw new Error("not asked"); } } as RemoteTaskGateway });

  it("gets no second approval when automatic discovery finds it after a message under a made-up tenant", async () => {
    const ask = asking("swept", "Delete it", { messageId: "swept-ask" });
    await w.send(w.alice, "start", { tenant: "made-up" }); await w.run(ask); await sweep(ask, working("swept-new"));
    expect([await rows("swept-new"), await rows("swept"), await requests("Delete it")]).toEqual([[""], ["made-up"], 1]);
  });

  it("can be tracked while the agent does not answer, if it is stored already", async () => {
    const { localId } = await w.observe(working("stored"));
    expect(await track("stored", "made-up", async () => { throw new Error("The agent is down."); })).toEqual({ localId, created: false });
  });

  it("is not taken for the one that another tenant has under the same ID, when nobody has read the agent's card yet", async () => {
    const { id } = await w.registry.add("https://unread.test/card");
    await w.at(id).observe(working("1", "ctx-of-none"));
    // Reading the task is the first contact with the agent, and brings its card.
    const get = async () => {
      await w.publish(id, { supportedInterfaces: ["", "acme"].map((tenant) => ({ url: "https://unread.test/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant })) });
      return working("1", "ctx-of-acme");
    };
    expect(await track("1", "acme", get, id)).toMatchObject({ created: true });
    expect(await rows("1")).toEqual(["", "acme"]);
  });

  // PGlite has one connection, so only PostgreSQL can show that two writers wait for each other.
  (postgres ? it : it.skip).each<[string, (id: string, ask: JsonValue) => Promise<unknown>]>([
    ["found by automatic discovery", (_id, ask) => sweep(ask)], ["tracked by somebody", (id, ask) => track(id, "", async () => ask)],
  ])("gets no second approval when it is %s at the moment in which the answer to a message arrives", async (way, store) => {
    const id = `moment-${way.split(" ")[0]}`, title = `Delete ${id}`, ask = asking(id, title, { messageId: `${id}-ask` });
    await w.send(w.alice, "start", { tenant: "made-up" });
    const em = w.orm.em.fork(), sql = (text: string) => em.getConnection().execute<unknown[]>(text, [], "all", em.getTransactionContext());
    await Promise.all([1, 2, 3].map(() => sql("select pg_sleep(0.1)"))); // Opens the connections, which can take longer than what follows.
    // Nothing can be stored until both have looked for the task, or one of them waits for the other.
    await em.begin(); await sql("lock table tasks in share mode");
    let stored: Promise<unknown> | undefined;
    const answered = w.run(ask, async () => { stored = store(id, ask); }); // The agent has the task as soon as it has the message.
    const waiting = () => sql("select distinct pid from pg_locks where not granted and database = (select oid from pg_database where datname = current_database())");
    try { await vi.waitFor(async () => expect(await waiting()).toHaveLength(2), { timeout: 20_000, interval: 20 }); } finally { await em.rollback(); }
    await answered; await stored;
    expect([(await rows(id)).length, await requests(title), await w.contributors(id)]).toEqual([1, 1, ["alice: starter"]]);
  }, 60_000);
});
