import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import { createServer as createSocketServer, type AddressInfo, type Server as SocketServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MikroORM } from "@mikro-orm/core";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { agentStatus } from "../../shared/agent-status";
import { APPROVAL_REQUEST_EXTENSION_URI, SKILL_ROUTING_EXTENSION } from "../../shared/extensions/uris";
import type { DurableTaskView } from "../../shared/task-types";
import { FilesystemArtifactStore } from "../adapters/blob/filesystem-artifact-store";
import { EncryptedDatabaseCredentialVault } from "../adapters/db/credential-vault";
import { AgentCardSnapshotEntity, AgentEntity, DecisionRequestEntity, MembershipEntity, TaskEntity } from "../adapters/db/entities";
import { createGrant } from "../adapters/db/grant-repository";
import { provisionIdentity } from "../adapters/db/identity-repository";
import { createDatabaseOrm } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { personActor, systemActor, type PersonActor } from "../application/ports/actor";
import type { OrganizationRole } from "../application/ports/identity";
import { SystemAccess } from "../application/services/access-policy";
import { APPROVAL_REQUEST_MEDIA_TYPE } from "../application/services/agent-approval";
import { openAgentApprovalIfRequested } from "./agent-approvals";
import { checkAgent, listAgents } from "./agent-discovery";
import { DatabaseAgentRegistry } from "./agent-registry";
import { acceptCommand, createCommandDispatcher } from "./commands";
import { trackRemoteTask } from "./discovery";

// Real agents over HTTP and a real database: the list answers from stored cards, whatever the agents do.
let directory: string, orm: MikroORM, registry: DatabaseAgentRegistry, server: Server, tokens: SocketServer, admin: PersonActor, organizationId: string;
const asked = new Map<string, number>();
const silent = new Set<string>();
const cards = new Map<string, Record<string, unknown>>();
/** What an agent answers to a message, by the path of its interface. */
const replies = new Map<string, unknown>();
/** What an agent waits for before it answers. */
const hold = new Map<string, () => Promise<void>>();
const held = new Set<Socket>();
let tokenRequests = 0;
const port = (of: { address(): unknown }) => (of.address() as AddressInfo).port;
const url = (name: string) => `http://127.0.0.1:${port(server)}/${name}.json`;
const options = (timeoutMs = 60_000) => ({ orm, registry, timeoutMs });

const card = (name: string, extra: Record<string, unknown> = {}) => ({ name, description: `${name} does things`, version: "1", protocolVersion: "1.0",
  supportedInterfaces: [{ url: `http://127.0.0.1:${port(server)}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }], capabilities: {},
  defaultInputModes: ["text/plain"], defaultOutputModes: ["text/plain"], skills: [{ id: "public", name: "Public", description: "", tags: [] }, { id: "private", name: "Private", description: "", tags: [] }], ...extra });
const answer: RequestListener = async (request, response) => {
  const name = request.url!.slice(1).replace(".json", "");
  asked.set(name, (asked.get(name) ?? 0) + 1);
  if (silent.has(name)) return;
  await hold.get(name)?.();
  if (request.method === "POST") {
    const { id } = JSON.parse(Buffer.concat(await request.toArray()).toString()) as { id: unknown };
    response.setHeader("Content-Type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result: replies.get(name) }));
    return;
  }
  response.setHeader("Content-Type", "application/json").end(JSON.stringify(cards.get(name) ?? card(name)));
};
const listen = async (one: Server | SocketServer) => { await new Promise<void>((done) => { one.listen(0, "127.0.0.1", done); }); };
const person = async (subject: string, role: OrganizationRole) =>
  personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject, organizationId, displayName: subject, role }), "web");
const add = (name: string) => registry.as(admin).add(url(name));
const removeAll = async () => { for (const agent of await registry.as(admin).list()) await registry.as(admin).remove(agent.id); };
const snapshots = (agentId: string) => orm.em.fork().count(AgentCardSnapshotEntity, { agentId });
/** As if the last check had been two minutes ago. */
const age = async (agentId: string) => {
  const row = await orm.em.fork().findOneOrFail(AgentEntity, { id: agentId });
  const back = (date?: Date | null) => date ? new Date(date.getTime() - 120_000) : null;
  await orm.em.fork().nativeUpdate(AgentEntity, { id: agentId }, { lastDiscoveryAt: back(row.lastDiscoveryAt), lastHealthyAt: back(row.lastHealthyAt) });
};

beforeAll(async () => {
  vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "true");
  vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ one: "a".repeat(64) }));
  vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "one");
  directory = await mkdtemp(join(tmpdir(), "a2a-agent-list-"));
  server = createServer(answer);
  tokens = createSocketServer((socket) => { tokenRequests++; held.add(socket); socket.on("error", () => undefined); });
  await Promise.all([listen(server), listen(tokens)]);
  orm = await createDatabaseOrm({ profile: "pglite", dataDir: join(directory, "db") });
  await orm.migrator.up();
  registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] });
  await registry.as(systemActor("provisioning")).list();
  organizationId = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!.id;
  admin = await person("admin", "admin");
}, 120_000);
afterAll(async () => {
  for (const socket of held) socket.destroy();
  server?.closeAllConnections(); server?.close(); tokens?.close();
  await orm?.close(true); await rm(directory, { recursive: true, force: true }); vi.unstubAllEnvs();
}, 60_000);

it("answers while an agent stays silent, and asks each agent once", async () => {
  silent.add("silent");
  const names = ["silent", ...Array.from({ length: 9 }, (_, index) => `agent-${index}`)];
  for (const name of names) await add(name);
  // Had the list waited for any answer, that agent would be reachable or not by now.
  const first = await listAgents(admin, options(1_500));
  expect(first.agents.map((agent) => [agent.reachable, agent.checking, agentStatus(agent)])).toEqual(names.map(() => [null, true, "checking"]));
  // Someone else reads the list meanwhile: the same checks go on.
  const second = await listAgents(admin, options());
  expect(second.agents).toHaveLength(names.length);
  await Promise.all([first.checks, second.checks]);
  expect(names.map((name) => asked.get(name))).toEqual(names.map(() => 1));

  const settled = (await listAgents(admin, options())).agents;
  expect(settled.map((agent) => [agent.name, agent.reachable, agent.checking, agentStatus(agent)]))
    .toEqual(names.map((name) => name === "silent" ? [undefined, false, false, "unreachable"] : [name, true, false, "ready"]));
  expect(settled[0]).toMatchObject({ error: "The agent has not answered yet.", reachedAt: null, checkedAt: expect.any(String) });
  // Nothing is asked again while the answers are young.
  expect(names.map((name) => asked.get(name))).toEqual(names.map(() => 1));
  await removeAll();
});

it("keeps the last card of an agent that stops answering, and stores a card only when it changed", async () => {
  const agent = await add("steady");
  await checkAgent(admin, agent, options());
  const [before] = (await listAgents(admin, options())).agents;
  await age(agent.id);
  await (await listAgents(admin, options())).checks;
  expect(asked.get("steady")).toBe(2); expect(await snapshots(agent.id)).toBe(1);

  silent.add("steady");
  await age(agent.id);
  const during = await listAgents(admin, options(200));
  expect(during.agents[0]).toMatchObject({ name: "steady", reachable: true, checking: true }); expect(agentStatus(during.agents[0])).toBe("ready");
  await during.checks;
  const [failed] = (await listAgents(admin, options())).agents;
  expect(failed).toMatchObject({ card: before.card, connection: before.connection, reachable: false, checking: false, reachedAt: during.agents[0].reachedAt });
  expect(Date.parse(failed.checkedAt!)).toBeGreaterThan(Date.parse(failed.reachedAt!)); expect(agentStatus(failed)).toBe("unreachable");
  await expect(checkAgent(admin, agent, options(200))).rejects.toThrow(/^The agent did not answer within/);
  expect(await snapshots(agent.id)).toBe(1);

  silent.delete("steady");
  await checkAgent(admin, agent, options());
  expect(await snapshots(agent.id)).toBe(1);
  cards.set("steady", card("steady", { version: "2" }));
  await checkAgent(admin, agent, options());
  expect(await snapshots(agent.id)).toBe(2);
  expect((await listAgents(admin, options())).agents[0]).toMatchObject({ reachable: true, card: { version: "2" } });
  await removeAll();
});

it("gives everyone who waits for one check the answer, also when the person who started it loses access", async () => {
  const agent = await add("shared-check");
  let answerNow = () => {};
  const asking = new Promise<void>((reached) => { hold.set("shared-check", () => { reached(); return new Promise<void>((go) => { answerNow = go; }); }); });
  const leaving = await person("leaving", "admin");
  const started = await listAgents(leaving, options());
  await asking;
  const own = checkAgent(leaving, agent, options());
  const other = checkAgent(admin, agent, options());
  await listAgents(admin, options()); // By now both have been let in and wait.
  await orm.em.fork().nativeUpdate(MembershipEntity, { id: leaving.membershipId }, { enabled: false });
  const refused = expect(own).rejects.toMatchObject({ status: 401 });
  answerNow();
  expect(await other).toMatchObject({ card: { name: "shared-check" } });
  await refused; await started.checks;
  expect(asked.get("shared-check")).toBe(1);
  expect((await listAgents(admin, options())).agents[0]).toMatchObject({ name: "shared-check", reachable: true, checking: false });
  hold.delete("shared-check");
  await removeAll();
});

it("reads the newest card of each kind when an older release stored many", async () => {
  const [plain, extended] = [await add("many"), await add("extended")];
  await (await listAgents(admin, options())).checks;
  const sql = orm.em.fork().getConnection();
  await sql.execute(`insert into agent_card_snapshots (id, agent_id, fetched_at, raw_card_json, normalized_card_json, compliance_json, digest, signature_status, kind)
    select gen_random_uuid(), id, now() - (n || ' minutes')::interval, '{}', '{"name": "old", "skills": []}', '{}', 'old', 'unsigned', 'public' from agents, generate_series(1, 3) n where id in (?, ?)`, [plain.id, extended.id]);
  await sql.execute(`insert into agent_card_snapshots (id, agent_id, fetched_at, raw_card_json, normalized_card_json, compliance_json, digest, signature_status, kind)
    select gen_random_uuid(), ?, now() - (n || ' days')::interval, '{}', jsonb_build_object('name', 'extended', 'skills', jsonb_build_array(jsonb_build_object('id', 'extra-' || n, 'name', 'Extra', 'description', '', 'tags', '[]'::jsonb))), '{}', 'old', 'unsigned', 'extended'
    from generate_series(1, 2) n`, [extended.id]);
  const agents = (await listAgents(admin, options())).agents;
  expect(agents.map((agent) => [agent.name, agent.extendedCard?.skills.map((skill) => skill.id)])).toEqual([["many", undefined], ["extended", ["extra-1"]]]);
  await removeAll();
});

it("stores the facts of a check without a credential or the exchange with the agent", async () => {
  const agent = await add("facts");
  await checkAgent(admin, agent, options());
  const stored = await orm.em.fork().findOneOrFail(AgentCardSnapshotEntity, { agentId: agent.id });
  expect(stored).toMatchObject({ kind: "public", resolvedCardUrl: url("facts"), signatureStatus: "unsigned", rawCardJson: card("facts"), complianceJson: { version: "1.0" } });
  expect(JSON.stringify(stored)).not.toMatch(/telemetry|durationMs/);
  expect(await orm.em.fork().findOneOrFail(AgentEntity, { id: agent.id })).toMatchObject({ displayName: "facts", description: "facts does things", protocolSnapshotVersion: "1.0" });
  await removeAll();
});

it("stores a card with text that no database holds, so that what the agent may ask for is known", async () => {
  cards.set("odd", card("odd", { description: "a\u0000b", name: `${"n".repeat(299)}😀`, capabilities: { extensions: [{ uri: APPROVAL_REQUEST_EXTENSION_URI, params: { half: "\ud83d" } }] } }));
  const agent = await add("odd");
  await checkAgent(admin, agent, options()); await checkAgent(admin, agent, options());
  const stored = await orm.em.fork().find(AgentCardSnapshotEntity, { agentId: agent.id });
  expect(stored).toHaveLength(1); // The same card again is recognized.
  expect(stored[0].normalizedCardJson).toMatchObject({ description: "a\ufffdb", capabilities: { extensions: [{ uri: APPROVAL_REQUEST_EXTENSION_URI, params: { half: "\ufffd" } }] } });
  await removeAll();
});

it("says that a card could not be stored, without the database's own words", async () => {
  cards.set("unstorable", card("unstorable"));
  const agent = await add("unstorable");
  const { registry } = options(), { recordFailure } = registry.outcomes(organizationId);
  vi.spyOn(registry, "outcomes").mockReturnValueOnce({ recordFailure, recordDiscovery: async () => { throw new Error("insert into agent_card_snapshots: out of space"); } });
  await expect(checkAgent(admin, agent, options())).rejects.toThrow(/^The agent answered, but its card could not be stored\.$/);
  expect((await listAgents(admin, options())).agents[0]).toMatchObject({ reachable: false, checking: false });
  await removeAll();
});

it("opens the first approval request of a new agent that nobody has listed yet", async () => {
  cards.set("approver", card("approver", { capabilities: { extensions: [{ uri: APPROVAL_REQUEST_EXTENSION_URI }] } }));
  const agent = await add("approver");
  await checkAgent(admin, agent, options()); // What registering does.
  const taskId = randomUUID();
  await orm.em.fork().getConnection().execute(`insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, remote_context_id, kind, state, created_at, updated_at)
    values (?, ?, ?, '', 'remote-1', 'ctx', 'task', 'TASK_STATE_INPUT_REQUIRED', now(), now())`, [taskId, organizationId, agent.id]);
  const view = { localId: taskId, taskId: "remote-1", tenant: "", agentId: agent.id, agentName: "approver", kind: "task", state: "TASK_STATE_INPUT_REQUIRED", createdAt: "", updatedAt: "", artifacts: [], referenceLinks: {},
    messages: [{ id: "m1", role: "agent", fromStatus: true, timestamp: "", parts: [{ id: "p", kind: "data", mediaType: APPROVAL_REQUEST_MEDIA_TYPE, value: { title: "Delete staging", action: { kind: "send_message", text: "Yes" } } }] }] } as DurableTaskView;
  await orm.em.fork().transactional((tx) => openAgentApprovalIfRequested(tx, new SystemAccess(systemActor("ingestion")), organizationId, view, new FilesystemArtifactStore(join(directory, "artifacts"))));
  expect(await orm.em.fork().find(DecisionRequestEntity, { taskId })).toMatchObject([{ status: "pending", title: "Delete staging" }]);
  await removeAll();
});

it("opens the approval request of an agent whose card nobody ever asked for", async () => {
  const interfaces = (name: string) => [{ url: `http://127.0.0.1:${port(server)}/a2a-${name}`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }];
  const store = new FilesystemArtifactStore(join(directory, "artifacts"));
  const waiting = (id: string) => ({ id, contextId: `ctx-${id}`, status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: `ask-${id}`, role: "ROLE_AGENT",
    parts: [{ data: { title: `Delete ${id}`, action: { kind: "send_message", text: "Yes" } }, mediaType: APPROVAL_REQUEST_MEDIA_TYPE }] } } });
  const requests = async (remoteTaskId: string) => { const task = await orm.em.fork().findOneOrFail(TaskEntity, { remoteTaskId }); return orm.em.fork().find(DecisionRequestEntity, { taskId: task.id }); };
  const extensions = { capabilities: { extensions: [{ uri: APPROVAL_REQUEST_EXTENSION_URI }] } };
  // One from A2A_REGISTERED_AGENTS, which only the web process reads: this worker does not have the variable.
  cards.set("seeded", card("seeded", { ...extensions, supportedInterfaces: interfaces("seeded") })); replies.set("a2a-seeded", { task: waiting("staging") });
  const [seeded] = await new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [url("seeded")] }).as(systemActor("provisioning")).list();
  await acceptCommand(admin, seeded.id, { text: "Clean up" }, randomUUID(), { orm, store });
  await createCommandDispatcher({ orm, store }).runOne();
  expect(await requests("staging")).toMatchObject([{ status: "pending", title: "Delete staging" }]);
  expect(await snapshots(seeded.id)).toBe(1);
  expect(asked.get("seeded")).toBe(1); // The card the message went out with, not one more request.

  // One whose first check failed. Then it learns to ask for approvals, and still nobody opens the list.
  silent.add("late"); cards.set("late", card("late", { supportedInterfaces: interfaces("late") })); replies.set("a2a-late", { task: waiting("first") });
  const late = await add("late");
  await expect(checkAgent(admin, late, options(200))).rejects.toThrow("did not answer");
  silent.delete("late");
  const say = async (reply: unknown) => { replies.set("a2a-late", reply); await acceptCommand(admin, late.id, { text: "Go on" }, randomUUID(), { orm, store }); await createCommandDispatcher({ orm, store }).runOne(); };
  await say({ task: waiting("first") });
  expect(await requests("first")).toEqual([]);
  cards.set("late", card("late", { ...extensions, supportedInterfaces: interfaces("late") }));
  await say({ task: waiting("second") });
  expect(await requests("second")).toMatchObject([{ status: "pending" }]);
  await say({ task: waiting("third") });
  expect(await snapshots(late.id)).toBe(2);

  // A task that somebody tracks by its ID can be the first thing Taskbay reads from an agent.
  cards.set("tracked", card("tracked", { ...extensions, supportedInterfaces: interfaces("tracked") })); replies.set("a2a-tracked", waiting("found"));
  const tracked = await add("tracked");
  await trackRemoteTask(admin, tracked.id, { taskId: "found" }, { orm, store });
  expect(await requests("found")).toMatchObject([{ status: "pending" }]);
  await removeAll();
});

it("asks no token server when it lists an agent with OAuth credentials", async () => {
  const agent = await add("oauth");
  await checkAgent(admin, agent, options());
  const origin = `https://127.0.0.1:${port(tokens)}`;
  await new EncryptedDatabaseCredentialVault(orm.em.fork()).store(systemActor("provisioning"), organizationId, agent.id, { origins: [origin],
    credential: { type: "oauthClient", issuer: origin, tokenEndpoint: `${origin}/token`, clientId: "taskbay", clientSecret: "not-a-real-secret" } });
  const listed = await listAgents(admin, options());
  await listed.checks;
  expect(listed.agents[0]).toMatchObject({ connection: { binding: "JSONRPC" }, reachable: true, checking: false });
  expect(tokenRequests).toBe(0);
  // A token server that never answers counts as an agent that never answers.
  await age(agent.id);
  const stale = await listAgents(admin, options(500));
  expect(stale.agents[0]).toMatchObject({ name: "oauth", checking: true });
  await stale.checks;
  expect(tokenRequests).toBe(1);
  expect((await listAgents(admin, options())).agents[0]).toMatchObject({ name: "oauth", reachable: false });
  await removeAll();
});

it("shows each person their agents and what they may send to", async () => {
  cards.set("shared", card("shared", { capabilities: { extensions: [{ uri: SKILL_ROUTING_EXTENSION }] } }));
  const agent = await add("shared");
  const grant = (who: PersonActor, skillId: string | null, permission: "read" | "operate") => orm.em.fork().transactional((tx) =>
    createGrant(tx, admin, { subjectType: "membership", subjectId: who.membershipId, agentId: agent.id, skillId, permission }));
  const [operator, reader, viewer, skilled, nobody] = [await person("operator", "operator"), await person("reader", "operator"), await person("viewer", "viewer"),
    await person("skilled", "operator"), await person("nobody", "operator")];
  // Reads all of the agent, or another skill of it, and may send to one skill.
  const [reads, mixed] = [await person("reads", "operator"), await person("mixed", "operator")];
  await grant(operator, null, "operate"); await grant(reader, null, "read"); await grant(viewer, null, "operate");
  const seen = async (who: PersonActor) => (await listAgents(who, options())).agents[0];
  await (await listAgents(admin, options())).checks;
  await grant(skilled, "public", "operate"); await grant(reads, null, "read"); await grant(reads, "public", "operate"); await grant(mixed, "private", "read"); await grant(mixed, "public", "operate");
  const everyone = [admin, operator, reader, viewer, skilled, reads, mixed];
  const entries = await Promise.all(everyone.map(seen));
  expect(entries.map((entry) => [entry.canOperate, entry.operableSkills, entry.skills!.map((skill) => skill.id).join(" ")]))
    .toEqual([[true, null, "public private"], [true, null, "public private"], [false, [], "public private"], [false, [], "public private"], [true, ["public"], "public"], [true, ["public"], "public private"], [true, ["public"], "public private"]]);
  // Exactly what the server accepts: without a skill only where none is needed, otherwise the listed ones.
  const store = new FilesystemArtifactStore(join(directory, "artifacts"));
  const accepted = (who: PersonActor, skillId?: string) => acceptCommand(who, agent.id, { text: "Hello", skillId }, randomUUID(), { orm, store }).then(() => true, (error: { status?: number }) => { expect(error.status).toBe(403); return false; });
  for (const [index, who] of everyone.entries()) {
    const skills = entries[index].operableSkills!;
    expect([who.displayName, await accepted(who), await accepted(who, "public"), await accepted(who, "private")])
      .toEqual([who.displayName, skills === null, skills === null || skills.includes("public"), skills === null || skills.includes("private")]);
  }
  expect((await listAgents(nobody, options())).agents).toEqual([]);
  await expect(checkAgent(nobody, agent, options())).rejects.toThrow("Unknown agent.");
  // A check shows a person no more than the list does.
  expect(await checkAgent(skilled, agent, options())).toMatchObject({ card: { description: "Restricted skill access", skills: [{ id: "public" }] }, report: { issues: [], passed: [] } });
  // An agent that does not promise to stay within a skill gets no message for one, so there is nothing they can send.
  cards.set("shared", card("shared")); await checkAgent(admin, agent, options());
  expect(await seen(reads)).toMatchObject({ canOperate: false, operableSkills: [] }); expect(await accepted(reads, "public")).toBe(false);
  expect(await seen(operator)).toMatchObject({ canOperate: true, operableSkills: null });
  await removeAll();
});
