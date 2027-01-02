import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe } from "vitest";
import { APPROVAL_REQUEST_EXTENSION_URI, SKILL_ROUTING_EXTENSION } from "../../../shared/extensions/uris";
import { personActor, systemActor, type PersonActor } from "../../application/ports/actor";
import type { OrganizationRole } from "../../application/ports/identity";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "../../application/services/agent-approval";
import type { DecideInput, OpenDecisionInput } from "../../application/services/decisions";
import { eventDigest } from "../../application/services/event-identity";
import type { JsonValue, TaskEventSource } from "../../domain/persistence-model";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { createDecisionService } from "../../runtime/decisions";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { createTaskObserver } from "../../runtime/task-persistence";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import type { DatabaseConfig } from "./config";
import { bootstrapDefaultLocalOrganization } from "./default-organization";
import { DecisionRequestEntity, MembershipEntity, SyncCursorEntity, TaskCommandEntity, TaskEntity } from "./entities";
import { createGrant } from "./grant-repository";
import { provisionIdentity } from "./identity-repository";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";

const HOUR = 3_600_000;
export const pause = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** What an agent reports about a task. Each task has a conversation of its own unless `contextId` says otherwise. */
export const working = (id: string, contextId = `ctx-${id}`, state = "TASK_STATE_WORKING"): JsonValue => ({ task: { id, contextId, status: { state } } });
/** The agent asks a person to approve something. `history` is what it remembers of the conversation. */
export const asking = (id: string, title = `Approve ${id}`, options: { contextId?: string; messageId?: string; history?: JsonValue[]; risk?: string } = {}): JsonValue => ({
  task: { id, contextId: options.contextId ?? `ctx-${id}`, history: options.history ?? [], status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: options.messageId ?? randomUUID(), role: "ROLE_AGENT",
    parts: [{ text: "May I?" }, { data: { title, risk: options.risk ?? "high", action: { kind: "send_message", text: `Yes: ${title}` } }, mediaType: APPROVAL_REQUEST_MEDIA_TYPE }] } } } });
/** The same, from an agent that says when that was. */
export const timed = (event: JsonValue, timestamp = new Date().toISOString()): JsonValue => { const { task } = event as { task: { status: object } }; return { task: { ...task, status: { ...task.status, timestamp } } } as JsonValue; };
/** The agent answers directly, in a conversation that it names or not. */
export const saying = (text: string, contextId?: string): JsonValue => ({ message: { messageId: randomUUID(), role: "ROLE_AGENT", ...(contextId ? { contextId } : {}), parts: [{ text }] } });
/** The message of a command as an agent returns it in the history of a task. */
export const said = ({ messageId }: { messageId: string }): JsonValue => ({ messageId, role: "ROLE_USER", parts: [{ text: "as the agent remembers it" }] });

export interface Target { taskId?: string; contextId?: string; config?: Record<string, unknown>; skillId?: string; messageId?: string; tenant?: string }

/** One agent that asks for approvals, an administrator and three operators, on the real services. The agent's answers are given per message. */
export async function approvalWorld(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "artifacts"));
  const options = { orm, store };
  if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
  await orm.migrator.up();
  const org = (await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations)).id;
  const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
  const CARD = { skills: [{ id: "public" }, { id: "other" }], capabilities: { extensions: [{ uri: SKILL_ROUTING_EXTENSION }, { uri: APPROVAL_REQUEST_EXTENSION_URI }] } };
  /** What the card of an agent says from now on. */
  const publish = (agentId: string, more: Record<string, JsonValue> = {}, displayName = "Agent") => registry.recordDiscovery(agentId, { resolvedCardUrl: "https://agent.test/card", rawCardJson: {}, complianceJson: {}, digest: eventDigest({ ...CARD, ...more }),
    signatureStatus: "unsigned", displayName, description: null, protocolSnapshotVersion: "1", normalizedCardJson: { ...CARD, ...more } } as never);
  const agent = await registry.add("https://agent.test/card");
  await publish(agent.id);
  const person = async (subject: string, role: OrganizationRole = "operator") =>
    personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject, displayName: subject, organizationId: org, role }), "web");
  const admin = await person("admin", "admin");
  const grant = (to: PersonActor, skillId: string | null = null, permission: "read" | "operate" = "operate", agentId = agent.id) => orm.em.fork().transactional((tx) =>
    createGrant(tx, admin, { subjectType: "membership", subjectId: to.membershipId, agentId, skillId, permission }));
  const operator = async (subject: string) => { const who = await person(subject); await grant(who); return who; };
  const [alice, bob, carol] = [await operator("alice"), await operator("bob"), await operator("carol")];

  /** What reached the agent, in order. */
  const delivered: Array<Record<string, JsonValue>> = [];
  /** What people send to an agent, and what it reports about its tasks by itself. */
  const at = (agentId: string) => ({
    send: async (who: PersonActor, text: string, to: Target = {}, key: string = randomUUID()) => {
      const command = await acceptCommand(who, agentId, { text, ...to }, key, options);
      await pause(); // Later facts have a later time.
      return command;
    },
    observe: async (event: JsonValue, extra: { origin?: "discovered"; skillId?: string; tenant?: string; source?: TaskEventSource } = {}) => {
      const view = await createTaskObserver({ organizationId: org, agentId, sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile", ...extra }, { ...options, sourceKey: randomUUID() })(event);
      await pause();
      return view;
    },
  });
  const { send, observe } = at(agent.id);
  /** A second agent that the same people may work with. Agents choose their IDs themselves, so it can use those of the first one. */
  const another = async () => {
    const { id } = await registry.add("https://another.test/card");
    await publish(id, {}, "Another");
    for (const who of [alice, bob, carol]) await grant(who, null, "operate", id);
    return { agentId: id, ...at(id) };
  };
  /**
   * Dispatches the next message. The agent answers with `answer`; an error stands for a connection that broke after sending. `justBefore` runs before
   * the last look at what holds the message, `meanwhile` once it left.
   */
  const run = async (answer: JsonValue | Error, justBefore?: () => Promise<unknown>, meanwhile?: () => Promise<unknown>) => {
    const ran = await createCommandDispatcher({ ...options, gateway: { dispatch: async (_agent, _command, params, beforeSend) => {
      await justBefore?.();
      await beforeSend?.();
      delivered.push(params);
      await meanwhile?.();
      if (answer instanceof Error) throw answer;
      return answer;
    } } }).runOne();
    await pause();
    return ran;
  };
  const task = (remote: string) => orm.em.fork().findOneOrFail(TaskEntity, { remoteTaskId: remote });
  /** The worker reads this task from the agent, now. `before` runs while the agent thinks about it. Answers when what was learned began. */
  const read = async (remote: string, answer: JsonValue, before?: () => Promise<unknown>) => {
    const taskId = (await task(remote)).id, cursors = () => orm.em.fork();
    await cursors().nativeUpdate(SyncCursorEntity, { resourceKey: { $ne: taskId } }, { status: "stopped" });
    await cursors().nativeUpdate(SyncCursorEntity, { taskId }, { status: "pending", availableAt: new Date() });
    await createReconciliationWorker({ ...options, gateway: { get: async () => { await before?.(); return answer; }, list: async () => { throw new Error("not asked"); } } }).runOne("reader", new AbortController().signal);
    await pause();
    return (await cursors().findOneOrFail(SyncCursorEntity, { taskId })).lastSyncedAt?.getTime();
  };
  const command = (id: string) => orm.em.fork().findOneOrFail(TaskCommandEntity, { id });
  const request = (id: string) => orm.em.fork().findOneOrFail(DecisionRequestEntity, { id });
  /** The newest request on a task. */
  const latest = async (remote: string) => (await orm.em.fork().find(DecisionRequestEntity, { taskId: (await task(remote)).id }, { orderBy: { createdAt: "desc" }, limit: 1 }))[0];
  /** Who caused the work on each of these tasks, which are asked for together, as a list does. */
  const causes = async (taskIds: string[]) => {
    const names = new Map([admin, alice, bob, carol].map((who) => [who.userId, who.displayName]));
    const found = await new DatabaseApprovalGate(orm.em.fork()).contributors(org, taskIds);
    return taskIds.map((id) => (found.get(id) ?? []).map(({ userId, started }) => `${names.get(userId)}: ${started ? "starter" : "sender"}`));
  };
  const contributors = async (remote: string) => (await causes([(await task(remote)).id]))[0];
  /** Why the server does not take a message from this person there, or undefined. */
  const refused = (who: PersonActor, to: Target) => send(who, "yes, go ahead", to).then(() => undefined, (error: { status: number; kind?: string }) => error.kind ?? `status ${error.status}`);
  /** Every message whose outcome is unknown was sent more than a day ago, so it started nothing that is found from now on. */
  const aged = () => { const dayBefore = new Date(Date.now() - 25 * HOUR); return orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { createdAt: dayBefore, dispatchedAt: dayBefore }); };
  /** After a test: nothing waits in the queue, and no lost message is a possible start of a task in the next test. */
  const tidy = async () => { while (await run(saying("Done"))) { /* All of them. */ } await aged(); };
  /** `who` starts a task and the agent asks for an approval. */
  const start = async (who: PersonActor, id: string, contextId?: string) => {
    await send(who, `start ${id}`, contextId ? { contextId } : {});
    await run(asking(id, undefined, { contextId }));
    return latest(id);
  };
  const service = () => createDecisionService(options);
  const decide = async (who: PersonActor, on: { id: string; currentRevision?: number }, outcome: DecideInput["outcome"], extra: Partial<DecideInput> = {}) => {
    const result = await service().decide({ principal: who, requestId: on.id, outcome, rationale: "Because", expectedRevision: on.currentRevision ?? 1, idempotencyKey: randomUUID(), ...extra });
    if (result.kind !== "decided") throw new Error(`Not decided: ${result.reason}`);
    await pause();
    return result;
  };
  const propose = async (who: PersonActor, remote: string, text: string, extra: Partial<OpenDecisionInput> = {}) => {
    const { request } = await service().open({ principal: who, taskId: (await task(remote)).id, requestKey: randomUUID(), title: "Proposal", summary: "", risk: "low",
      action: { kind: "send_message", text }, expiresAt: new Date(Date.now() + HOUR), ...extra });
    await pause();
    return request;
  };
  /** Changes what is fixed once a request is open, behind the database's back. */
  const rewrite = async (id: string, column: "expires_at" | "policy_json" | "risk", value: unknown) => {
    await orm.em.fork().transactional(async (tx) => {
      const sql = (text: string, args: unknown[] = []) => tx.getConnection().execute(text, args, "all", tx.getTransactionContext());
      await sql("alter table decision_requests disable trigger user");
      await sql(`update decision_requests set ${column} = ? where id = ?`, [value, id]);
      await sql("alter table decision_requests enable trigger user");
    });
    await pause();
  };
  /** Lets a request run out now. No worker has closed it yet. */
  const runOut = (id: string) => rewrite(id, "expires_at", new Date());
  const expire = async (id: string) => { await runOut(id); await service().expireDue(); await pause(); };
  const enabled = (who: PersonActor, on: boolean) => orm.em.fork().nativeUpdate(MembershipEntity, { id: who.membershipId }, { enabled: on });
  return { orm, store, options, org, agentId: agent.id, admin, alice, bob, carol, person, operator, grant, enabled, registry, publish, at, another, delivered, send, run, observe, read, task, command, request, latest, causes, contributors, refused, aged, tidy, start, service, decide, propose, rewrite, runOut, expire };
}
export type ApprovalWorld = Awaited<ReturnType<typeof approvalWorld>>;

/** Runs a suite on PGlite, and on PostgreSQL where one is configured. */
export function onEachDatabase(name: string, suite: (open: () => Promise<{ world: ApprovalWorld; close: () => Promise<void> }>, postgres: boolean) => void) {
  const opener = (config: (directory: string) => DatabaseConfig) => async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-taskbay-approvals-"));
    const world = await approvalWorld(config(directory), directory);
    return { world, close: async () => { await world.orm.close(true); await rm(directory, { recursive: true, force: true }); } };
  };
  describe(`${name}, on PGlite`, () => suite(opener((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })), false));
  const url = process.env.A2A_TEST_POSTGRES_URL;
  if (process.env.CI === "true" && !url) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
  if (url && !decodeURIComponent(new URL(url).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
  (url ? describe : describe.skip)(`${name}, on PostgreSQL`, () => suite(opener(() => ({ profile: "postgresql", url: url! })), true));
}
