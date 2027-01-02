import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDatabaseOrm } from "./orm";
import { provisionIdentity } from "./identity-repository";
import type { DatabaseConfig } from "./config";
import { createPersistenceRepositories } from "./repositories";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { personActor, systemActor } from "../../application/ports/actor";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { DatabaseAuditLog } from "./audit-log";
import { accessFor } from "../../runtime/access";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { AcceptCommandService, parseCommandRequest } from "../../application/services/accept-command";
import { COMMAND_TOPIC } from "../../application/services/task-command";
import { SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import type { A2ACommandGateway } from "../../application/ports/command-dispatch";
import { OutboxMessageEntity, TaskCommandEntity, TaskEventEntity, TaskEntity } from "./entities";
import { SystemAccess } from "../../application/services/access-policy";

/** What Taskbay itself sees: every task. */
const everything = new SystemAccess(systemActor("ingestion"));

async function contract(config: DatabaseConfig, directory: string) {
  let orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "objects"));
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
    const agent = await registry.add("https://commands.example.test/card");
    const org = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!;
    const admin = personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject: "admin", organizationId: org.id, displayName: "Admin", role: "admin" }), "web");
    const input = { text: "Durable send", messageId: "stable-input", parts: [{ raw: "aGVsbG8=", mediaType: "text/plain" }] };
    const command = await acceptCommand(admin, agent.id, input, "one", { orm, store });
    const duplicates = await Promise.all([acceptCommand(admin, agent.id, input, "one", { orm, store }), acceptCommand(admin, agent.id, input, "one", { orm, store })]);
    expect(duplicates.map((item) => item.id)).toEqual([command.id, command.id]);
    expect(await orm.em.fork().count(OutboxMessageEntity, {})).toBe(1);
    expect(await orm.em.fork().count(TaskCommandEntity, {})).toBe(1);
    expect(JSON.stringify(await orm.em.fork().find(TaskCommandEntity, {}))).not.toContain("aGVsbG8=");
    await expect(acceptCommand(admin, agent.id, { text: "Different" }, "one", { orm, store })).rejects.toMatchObject({ status: 409 });
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(randomUUID(), command.id)).toBeUndefined();
    // Intent and outbox either both commit or both roll back.
    await expect(orm.em.fork().transactional(async (em) => {
      const access = await accessFor(em, admin);
      const ports = { ...createPersistenceRepositories(em, access), access, audit: new DatabaseAuditLog(em), gate: new DatabaseApprovalGate(em), operators: async () => [] };
      ports.outbox.enqueue = async () => { throw new Error("Outbox failure"); };
      return new AcceptCommandService({ store, understoodExtensions: [] }).acceptWithin(ports, parseCommandRequest(agent.id, { text: "Rollback" }), "rollback");
    })).rejects.toThrow("Outbox failure");
    expect(await orm.em.fork().count(TaskCommandEntity, {})).toBe(1);
    // Pending command survives a complete database-owner restart.
    await orm.close(true); orm = await createDatabaseOrm(config);
    const deliveries: string[] = [];
    const gateway: A2ACommandGateway = { dispatch: async (_agent, cmd, params) => {
      deliveries.push(cmd.messageId);
      expect(params.parts).toEqual(input.parts);
      return { task: { id: "remote-command", status: { state: "TASK_STATE_COMPLETED" } } };
    } };
    const one = createCommandDispatcher({ orm, store, gateway, owner: "worker-one" });
    const two = createCommandDispatcher({ orm, store, gateway, owner: "worker-two" });
    const jobs = await Promise.all([one.runOne(), two.runOne()]);
    expect(jobs.filter(Boolean)).toHaveLength(1);
    expect(deliveries).toEqual(["stable-input"]);
    const success = (await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, command.id))!;
    expect(success.status).toBe("succeeded");
    expect(success.dispatchedAt!.getTime()).toBeGreaterThan(success.createdAt.getTime());
    expect(success.resultJson).toMatchObject({ event: { task: { id: "remote-command" } } });
    expect(await orm.em.fork().count(TaskEventEntity, {})).toBe(2);
    expect((await orm.em.fork().findOneOrFail(OutboxMessageEntity, { aggregateId: command.id })).status).toBe("processed");
    // A remote failure may have accepted the send. Never silently resend it.
    const uncertain = await acceptCommand(admin, agent.id, { text: "Uncertain" }, "uncertain", { orm, store });
    let attempts = 0;
    const failing = createCommandDispatcher({ orm, store, gateway: { dispatch: async () => { attempts++; throw new Error("Secret upstream detail"); } } });
    await failing.runOne(); await failing.runOne();
    expect(attempts).toBe(1);
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, uncertain.id)).toMatchObject({ status: "uncertain" });
    expect(JSON.stringify(await orm.em.fork().find(TaskCommandEntity, {}))).not.toContain("Secret upstream detail");
    // A definite refusal by the agent settles the command as rejected with a kind, is never redispatched, and keeps the agent's text out.
    const refused = await acceptCommand(admin, agent.id, { text: "Refused" }, "refused", { orm, store });
    let refusals = 0;
    const refusing = createCommandDispatcher({ orm, store, gateway: { dispatch: async () => { refusals++; throw new RemoteRejection("unsupported_operation", -32004); } } });
    await refusing.runOne(); await refusing.runOne();
    expect(refusals).toBe(1);
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, refused.id))
      .toMatchObject({ status: "rejected", errorKind: "unsupported_operation", lastError: "Agent rejected the request: unsupported_operation." });
    expect((await orm.em.fork().findOneOrFail(OutboxMessageEntity, { aggregateId: refused.id })).status).toBe("failed");
    // The same key answers with the same refusal; a new key is a new command.
    expect((await acceptCommand(admin, agent.id, { text: "Refused" }, "refused", { orm, store })).id).toBe(refused.id);
    expect((await acceptCommand(admin, agent.id, { text: "Refused" }, "refused-again", { orm, store })).id).not.toBe(refused.id);
    await orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: (await orm.em.fork().findOneOrFail(TaskCommandEntity, { idempotencyKey: "refused-again" })).id }, { status: "processed" });
    // Expired lease recovery is fenced; even a restarted worker does not send again.
    const interrupted = await acceptCommand(admin, agent.id, { text: "Interrupted" }, "interrupted", { orm, store });
    const past = new Date(Date.now() - 120_000);
    const leased = await orm.em.fork().transactional((em) => createPersistenceRepositories(em).outbox.claim(COMMAND_TOPIC, "old-worker", new Date(), new Date(Date.now() + 1000)));
    await orm.em.fork().nativeUpdate(OutboxMessageEntity, { id: leased!.message.id }, { leaseUntil: past });
    expect(await createPersistenceRepositories(orm.em.fork()).outbox.finish(leased!.message.id, org.id, "old-worker", new Date(), {
      status: "processed", availableAt: new Date(), processedAt: new Date(), lastError: null,
    })).toBe(false);
    await failing.runOne();
    expect(attempts).toBe(1);
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, interrupted.id)).toMatchObject({ status: "uncertain", dispatchedAt: null });
    // Pre-dispatch discovery failures retry with stable message IDs and a bound.
    const retry = await acceptCommand(admin, agent.id, { text: "Retry" }, "retry", { orm, store });
    const retryIds: string[] = [];
    const handedOver: Array<number | undefined> = [];
    const safe = createCommandDispatcher({ orm, store, gateway: { dispatch: async (_agent, cmd) => {
      retryIds.push(cmd.messageId); handedOver.push((await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, retry.id))!.dispatchedAt?.getTime());
      throw new SafeDispatchRetry("Before network dispatch");
    } } });
    for (let count = 0; count < 3; count++) {
      await orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: retry.id }, { availableAt: new Date(0) });
      await safe.runOne();
    }
    expect(retryIds).toEqual([retry.messageId, retry.messageId, retry.messageId]);
    // Each attempt says when it was handed over.
    expect(handedOver).toEqual([...new Set(handedOver)].sort()); expect(handedOver).toHaveLength(3);
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, retry.id)).toMatchObject({ status: "failed" });
    // Losing a lease during response ingestion rolls back its event/projection.
    const fenced = await acceptCommand(admin, agent.id, { text: "Fenced" }, "fenced", { orm, store });
    const fenceWorker = createCommandDispatcher({ orm, store, gateway: { dispatch: async () => {
      await orm.em.fork().nativeUpdate(OutboxMessageEntity, { aggregateId: fenced.id }, { leaseUntil: past });
      return { task: { id: "must-rollback", status: { state: "TASK_STATE_COMPLETED" } } };
    } } });
    await fenceWorker.runOne();
    expect(await orm.em.fork().count(TaskEntity, { remoteTaskId: "must-rollback" })).toBe(0);
    expect(await orm.em.fork().count(TaskEventEntity, {})).toBe(2);
    await failing.runOne();
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, fenced.id)).toMatchObject({ status: "uncertain" });
    // The same key can belong to another organization; foreign agents cannot.
    const other = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "other",
      name: "Other", createdAt: new Date(), updatedAt: new Date() });
    const otherAgent = await createPersistenceRepositories(orm.em.fork()).agents.insert({ id: randomUUID(), organizationId: other.id,
      cardUrl: "https://other.example.test/card", source: "managed", enabled: true, displayName: null, description: null,
      protocolSnapshotVersion: null, lastDiscoveryAt: null, lastHealthyAt: null, createdAt: new Date(), updatedAt: new Date() });
    const otherAdmin = personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject: "other", organizationId: other.id, displayName: "Other", role: "admin" }), "web");
    const acceptOther = (agentId: string) => acceptCommand(otherAdmin, agentId, { text: "Other" }, "one", { orm, store });
    await expect(acceptOther(agent.id)).rejects.toMatchObject({ status: 404 });
    const otherCommand = await acceptOther(otherAgent.id);
    expect(otherCommand.id).not.toBe(command.id);
    await createCommandDispatcher({ orm, store, gateway: { dispatch: async () => ({ message: {
      messageId: "other-direct", role: "ROLE_AGENT", parts: [{ text: "Other answer" }],
    } }) } }).runOne();
    const otherResult = (await createPersistenceRepositories(orm.em.fork()).commands.findById(other.id, otherCommand.id))!;
    expect(otherResult.status).toBe("succeeded");
    expect(await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, otherCommand.id)).toBeUndefined();
    const otherLocalId = (otherResult.resultJson as { localId: string }).localId;
    expect(await createPersistenceRepositories(orm.em.fork(), everything).tasks.findById(org.id, otherLocalId)).toBeUndefined();
    expect(await createPersistenceRepositories(orm.em.fork(), everything).tasks.findById(other.id, otherLocalId)).toMatchObject({ kind: "message", remoteTaskId: null });
    // Before the first card snapshot, the SDK's effective tenant still becomes the new task's durable identity.
    const defaultSend = await acceptCommand(admin, agent.id, { text: "Use the interface default" }, "tenant-default", { orm, store });
    await createCommandDispatcher({ orm, store, gateway: { dispatch: async () => ({ tenant: "acme", task: {
      id: "default-tenant-task", status: { state: "TASK_STATE_COMPLETED" },
    } }) } }).runOne();
    const defaultResult = (await createPersistenceRepositories(orm.em.fork()).commands.findById(org.id, defaultSend.id))!;
    expect(defaultResult.status).toBe("succeeded");
    expect(await createPersistenceRepositories(orm.em.fork(), everything).tasks.findById(org.id, (defaultResult.resultJson as { localId: string }).localId)).toMatchObject({ tenant: "acme" });
    expect(await orm.migrator.checkSchema()).toBe(false);
  } finally { await orm.close(true); }
}
async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-commands-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
describe("TSK-007 REL-001 PGlite commands", () => {
  it("persists intent, fences dispatch, recovers restart and prevents uncertain retries", async () => {
    await temporary((directory) => contract({ profile: "pglite", dataDir: join(directory, "db") }, directory));
  });
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("TST-001 PostgreSQL commands", () => {
  it("passes the same command and lease contract", async () => {
    await temporary((directory) => contract({ profile: "postgresql", url: postgresUrl! }, directory));
  });
});
