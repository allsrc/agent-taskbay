import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MikroORM } from "@mikro-orm/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SKILL_ROUTING_EXTENSION } from "../../../shared/extensions/uris";
import { personActor, systemActor, type PersonActor } from "../../application/ports/actor";
import type { OrganizationRole } from "../../application/ports/identity";
import { DecisionService } from "../../application/services/decisions";
import { TaskWorkflowService } from "../../application/services/task-workflow";
import type { DeliveryRecord } from "../../domain/channel-model";
import type { JsonValue } from "../../domain/persistence-model";
import * as agentExtensions from "../../runtime/agent-extensions";
import * as agUi from "../../runtime/ag-ui";
import * as artifacts from "../../runtime/artifacts";
import * as audit from "../../runtime/audit";
import * as channelsApprovals from "../../runtime/channels/approvals";
import * as channelsDelivery from "../../runtime/channels/delivery";
import * as channelsHealth from "../../runtime/channels/health";
import * as channelsInbox from "../../runtime/channels/inbox";
import * as channelsMine from "../../runtime/channels/my-channels";
import * as channelsPorts from "../../runtime/channels/ports";
import * as channelsSettings from "../../runtime/channels/settings";
import * as channelsWebhook from "../../runtime/channels/webhook";
import * as channelsWiring from "../../runtime/channels/wiring";
import * as commands from "../../runtime/commands";
import * as decisions from "../../runtime/decisions";
import * as discovery from "../../runtime/discovery";
import * as discoveryCursors from "../../runtime/discovery-cursors";
import * as freshness from "../../runtime/freshness";
import * as inbox from "../../runtime/inbox";
import * as notificationDelivery from "../../runtime/notification-delivery";
import * as notifications from "../../runtime/notifications";
import * as projectionRebuild from "../../runtime/projection-rebuild";
import * as push from "../../runtime/push";
import * as reconciliation from "../../runtime/reconciliation";
import * as subscriptions from "../../runtime/subscriptions";
import * as taskHistory from "../../runtime/task-history";
import * as taskPersistence from "../../runtime/task-persistence";
import * as workflow from "../../runtime/workflow";
import { accessFor } from "../../runtime/access";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { channelStore } from "./channels.test.support";
import type { DatabaseConfig } from "./config";
import { ArtifactAccessEntity, DecisionRequestEntity, MembershipEntity, SecurityAuditEntity, TaskAssignmentEventEntity, TaskCommandEntity, TaskEntity } from "./entities";
import { createGrant } from "./grant-repository";
import { provisionIdentity } from "./identity-repository";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";

const HOUR = 3_600_000;
const working = (id: string, state = "TASK_STATE_WORKING"): JsonValue => ({ task: { id, contextId: `ctx-${id}`, status: { state, timestamp: "2026-10-03T00:00:00Z" } } });

/** What somebody got: the status of a refusal, "nothing" for an answer that shows nothing, or "answered". */
async function outcome(work: () => unknown): Promise<unknown> {
  try {
    const value = await work() as { items?: unknown[]; tasks?: unknown[] } | unknown[] | undefined | number | boolean;
    const list = Array.isArray(value) ? value : value && typeof value === "object" ? value.items ?? value.tasks : undefined;
    return !value || list?.length === 0 ? "nothing" : "answered";
  } catch (error) { return (error as { status?: number }).status ?? error; }
}

function suite(open: (directory: string) => DatabaseConfig) {
  let directory: string, orm: MikroORM, store: FilesystemArtifactStore, org: string, agentId: string;
  let admin: PersonActor, operator: PersonActor, reader: PersonActor, nobody: PersonActor, foreignAdmin: PersonActor, task: { localId: string }, free: { localId: string }, owned: { localId: string }, sent: string;
  const options = () => ({ orm, store });
  const person = async (subject: string, role: OrganizationRole, organizationId = org) =>
    personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject, displayName: subject, organizationId, role }), "web");
  const grant = (to: PersonActor, permission: "read" | "operate", skillId: string | null = null) => orm.em.fork().transactional((tx) =>
    createGrant(tx, admin, { subjectType: "membership", subjectId: to.membershipId, agentId, skillId, permission }));
  const membership = (who: PersonActor, change: Partial<{ role: string; enabled: boolean }>) => orm.em.fork().nativeUpdate(MembershipEntity, { id: who.membershipId }, change);
  const observe = (event: JsonValue, skillId: string | null = null) => taskPersistence.createTaskObserver({ organizationId: org, agentId, skillId, sessionId: randomUUID(), requestId: randomUUID() }, options())(event);
  const dispatch = (answer: JsonValue) => commands.createCommandDispatcher({ ...options(), gateway: { dispatch: async () => answer } }).runOne();
  const work = () => workflow.createWorkflowService({ orm });
  const fact = (key: string) => orm.em.fork().findOneOrFail(SecurityAuditEntity, { eventKey: key });
  const FILE = "a".repeat(64);
  const command = (id: string) => orm.em.fork().findOneOrFail(TaskCommandEntity, { id });
  const service = () => decisions.createDecisionService(options());
  const request = async (by: PersonActor, taskId: string, extra: object = {}) => (await service().open({ principal: by, taskId, requestKey: randomUUID(), title: "Approve", summary: "", risk: "low",
    action: { kind: "send_message", text: "Go ahead" }, expiresAt: new Date(Date.now() + HOUR), policy: { separationOfDuties: false }, ...extra })).request;
  const decide = (by: PersonActor, requestId: string, answer: "approve" | "reject" = "reject") => service().decide({ principal: by, requestId, outcome: answer, rationale: "Because", expectedRevision: 1, idempotencyKey: randomUUID() });

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "agent-taskbay-actor-"));
    const config = open(directory);
    // Live updates choose their source from the settings, not from the database handed to them, so both must name the same one.
    vi.stubEnv("A2A_DATABASE_PROFILE", config.profile);
    if (config.profile === "postgresql") vi.stubEnv("A2A_DATABASE_URL", config.url);
    orm = await createDatabaseOrm(config);
    store = new FilesystemArtifactStore(join(directory, "objects"));
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
    const agent = await registry.add("https://agent.test/card"); agentId = agent.id;
    await registry.recordDiscovery(agentId, { resolvedCardUrl: agent.cardUrl, rawCardJson: {}, complianceJson: {}, digest: "d".repeat(64), displayName: "Agent", description: null, protocolSnapshotVersion: "1",
      normalizedCardJson: { skills: [{ id: "public" }, { id: "other" }], capabilities: { extensions: [{ uri: SKILL_ROUTING_EXTENSION }] } } });
    const { organizations } = createPersistenceRepositories(orm.em.fork());
    org = (await organizations.findBySlug("local"))!.id;
    const foreign = await organizations.getOrCreate({ id: randomUUID(), slug: "foreign", name: "Foreign", createdAt: new Date(), updatedAt: new Date() });
    [admin, operator, reader, nobody] = [await person("admin", "admin"), await person("operator", "operator"), await person("reader", "operator"), await person("nobody", "operator")];
    foreignAdmin = await person("foreign", "admin", foreign.id);
    await grant(operator, "operate"); await grant(reader, "read");
    // Approvals are opened on the first task, which holds messages to it. Messages go to the second.
    task = await observe(working("shared")); free = await observe(working("free"));
    sent = (await commands.acceptCommand(admin, agentId, { text: "Start" }, "started", options())).id;
    await dispatch(working("answer"));
    await request(admin, task.localId);
    owned = await observe(working("owned"));
    await work().claim(admin, owned.localId);
    await orm.em.fork().insert(ArtifactAccessEntity, { id: randomUUID(), organizationId: org, taskId: task.localId, digest: FILE });
  }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await orm?.close(true); await rm(directory, { recursive: true, force: true }); });

  describe("every runtime function", () => {
    const remote = { get: async () => working("shared") };
    const agent = { list: async () => ({ tasks: [], nextPageToken: "" }), get: async (_agent: unknown, _tenant: string, id: string) => working(id) };
    const allowed = { webhook: true, slack: true, teams: false, emailHosts: [], testOrigin: null }, channelSettings = () => channelsSettings.createChannelSettings({ orm, allowed });
    const myChannels = () => channelsMine.createMyChannels({ orm, allowed });
    const body = (key: string) => ({ threadId: "thread", runId: key, messages: [{ id: "m", role: "user", content: "Hi" }] });
    const send = (input: object) => (who: PersonActor) => commands.acceptCommand(who, agentId, input, randomUUID(), options());
    /** What a person gets with no grant, with a read grant, with an operate grant, and as administrator of another organization. */
    const CALLS: Array<[string, (who: PersonActor) => unknown, [none: unknown, read: unknown, operate: unknown, foreign: unknown]]> = [
      ["acceptCommand", send({ text: "Hi" }), [403, 403, "answered", 404]],
      ["acceptCommand: reply", send({ text: "Hi", taskId: "free" }), [404, 403, "answered", 404]],
      ["acceptCommand: cancel", send({ action: "cancelTask", taskId: "shared" }), [404, 403, "answered", 404]],
      ["readCommand", (who) => commands.readCommand(who, sent, orm), ["nothing", "answered", "answered", "nothing"]],
      ["waitForCommand", (who) => commands.waitForCommand(who, sent, undefined, orm), [404, "answered", "answered", 404]],
      ["withTaskQueries", (who) => taskPersistence.withTaskQueries(who, (queries, id) => queries.detail(id, task.localId), orm, store), ["nothing", "answered", "answered", "nothing"]],
      ["withTaskQueries: list", (who) => taskPersistence.withTaskQueries(who, (queries, id) => queries.contentPage(id), orm, store), ["nothing", "answered", "answered", "nothing"]],
      ["readTaskFeed", (who) => subscriptions.readTaskFeed(who, task.localId, 0, orm), [404, "answered", "answered", 404]],
      ["ensureTaskSubscription", (who) => subscriptions.ensureTaskSubscription(who, agentId, "", "shared", orm), [404, 403, "answered", 404]],
      ["advertisedExtensionUris", (who) => agentExtensions.advertisedExtensionUris(who, agentId, orm), [403, "answered", "answered", 403]],
      ["startAgUiRun", async (who) => { const run = await agUi.startAgUiRun(who, agentId, body(who.userId), new AbortController().signal, options()); await run.cancel(); return true; }, [403, 403, "answered", 404]],
      ["refreshTaskHistory", (who) => taskHistory.refreshTaskHistory(who, task.localId, {}, { ...options(), gateway: remote }), [404, 403, "answered", 404]],
      ["listDecisions", (who) => decisions.listDecisions(who, {}, { orm }), ["nothing", "answered", "answered", "nothing"]],
      ["readConversationApprovals", async (who) => (await decisions.readConversationApprovals(who, task.localId, { orm }))?.decisions, ["nothing", "answered", "answered", "nothing"]],
      ["readDecision", async (who) => decisions.readDecision(who, (await request(admin, task.localId)).id, options()), ["nothing", "answered", "answered", "nothing"]],
      ["listEligibleReviewers", (who) => decisions.listEligibleReviewers(who, task.localId, { orm }), ["nothing", "answered", "answered", "nothing"]],
      // A building block: what the person behind the ports may do with a request of their own organization.
      ["standings", async (who) => { const open = await request(admin, task.localId), em = orm.em.fork(); return (await decisions.standings(decisions.decisionPorts(em, await accessFor(em, who)), [open])).of(open).mayDecide; }, ["nothing", "nothing", "answered", 403]],
      ["createDecisionService: open", (who) => request(who, task.localId), [404, 403, "answered", 404]],
      ["createDecisionService: decide", async (who) => decide(who, (await request(admin, task.localId)).id), [404, 403, "answered", 404]],
      ["createDecisionService: revise", async (who) => service().revise({ principal: who, requestId: (await request(admin, task.localId)).id, expectedRevision: 1, action: { kind: "send_message", text: "Other" } }), [404, 403, "answered", 404]],
      ["createAuditService: one task", (who) => audit.createAuditService({ orm }).page(who, { taskId: task.localId, limit: 5 }), [404, "answered", "answered", 404]],
      ["createAuditService: everything", (who) => audit.createAuditService({ orm }).page(who, { limit: 5 }), [403, 403, 403, "answered"]], // Their own organization's.
      ["recordCancelRelatedAudit", (who) => audit.recordCancelRelatedAudit(who, task.localId, { runId: randomUUID(), requested: 1, canceled: 1, refused: 0, failed: 0 }, { orm }).then(() => true), [404, "answered", "answered", 404]],
      ["readInbox", (who) => inbox.readInbox(who, {}, { orm }), ["nothing", "answered", "answered", "nothing"]],
      ["listInbox", (who) => notifications.listInbox(who, { unreadOnly: false, limit: 5 }, { orm }), ["nothing", "nothing", "nothing", "nothing"]],
      ["markRead", (who) => notifications.markRead(who, { all: true }, { orm }), ["nothing", "nothing", "nothing", "nothing"]],
      ["channelStatus", (who) => notifications.channelStatus(who, { orm }), [403, 403, 403, "answered"]], // Their own organization's.
      ["sendTestNotification", (who) => notifications.sendTestNotification(who, { orm }).then(() => true), [403, 403, 403, "answered"]],
      ["browseRemoteTasks", (who) => discovery.browseRemoteTasks(who, agentId, {}, { ...options(), gateway: agent }), [404, 403, "answered", 404]],
      ["trackRemoteTask", (who) => discovery.trackRemoteTask(who, agentId, { taskId: `tracked-by-${who.userId}` }, { ...options(), gateway: agent }), [404, 403, "answered", 404]],
      ["authorizedArtifact", (who) => artifacts.authorizedArtifact(who, FILE, orm), ["nothing", "answered", "answered", "nothing"]],
      // It says that something changed and nothing else, so it needs no grant.
      ["openFreshness", async (who) => { await (await freshness.openFreshness(who, new AbortController().signal, orm)).cancel(); return true; }, ["answered", "answered", "answered", "answered"]],
      ["readWorkflow", (who) => workflow.readWorkflow(who, task.localId, { orm }), ["nothing", "answered", "answered", "nothing"]],
      ["createWorkflowService: claim", (who) => work().claim(who, task.localId), [404, 403, "answered", 404]],
      ["createWorkflowService: assign", (who) => work().assign(who, task.localId, operator.membershipId), [404, 403, "answered", 404]],
      ["createWorkflowService: setDue", (who) => work().setDue(who, task.localId, new Date(Date.now() + HOUR)), [404, 403, "answered", 404]],
      ["createWorkflowService: addNote", (who) => work().addNote(who, task.localId, { body: "Note", noteKey: randomUUID() }), [404, 403, "answered", 404]],
      ["createWorkflowService: release", (who) => work().release(who, task.localId), [404, 403, "answered", 404]],
      ["createWorkflowService: setPolicy", (who) => work().setPolicy(who, { agentId: null, targetMembershipId: who.membershipId, enabled: false }), [403, 403, 403, "answered"]], // Their own organization's.
      ["listPolicies", (who) => workflow.listPolicies(who, { orm }), [403, 403, 403, "answered"]],
      ["readApprovalAudience", (who) => channelsApprovals.readApprovalAudience(who, agentId, { orm, allowed }), ["nothing", 403, "answered", "nothing"]],
      ["readTold", async (who) => channelsApprovals.readTold(who, (await request(admin, task.localId)).id, { orm, allowed }), ["nothing", 403, "answered", "nothing"]],
      // Channels belong to an organization, so a foreign administrator finds their own, and there are none yet.
      ["readChannels", (who) => channelsSettings.readChannels(who, { orm, allowed }).then(() => true), [403, 403, 403, "answered"]],
      ["readNotSent", (who) => channelsSettings.readNotSent(who, "slack", { orm }), [403, 403, 403, "nothing"]],
      ["createChannelSettings: check", (who) => channelSettings().check(who, "slack"), [403, 403, 403, 409]],
      ["createChannelSettings: turnOff", (who) => channelSettings().turnOff(who, "slack"), [403, 403, 403, "nothing"]],
      ["createChannelSettings: forget", (who) => channelSettings().forget(who, "slack"), [403, 403, 403, "nothing"]],
      ["createChannelSettings: save", (who) => channelSettings().save(who, "slack", { config: {}, version: null }), [403, 403, 403, "answered"]],
      // One's own, so it needs no grant. Nothing is connected yet, and nobody has a link; what one may do with those of others is in the tests of the function.
      ["createMyChannels: read", (who) => myChannels().read(who), ["answered", "answered", "answered", "answered"]],
      ["createMyChannels: choose", (who) => myChannels().choose(who, { quietHours: null }).then(() => true), ["answered", "answered", "answered", "answered"]],
      ["createMyChannels: startLink", (who) => myChannels().startLink(who, "slack", "somebody@example.com"), [409, 409, 409, 409]],
      ["createMyChannels: confirm", (who) => myChannels().confirm(who, randomUUID(), "12345678"), [404, 404, 404, 404]],
      ["createMyChannels: unlink", (who) => myChannels().unlink(who, randomUUID()), [404, 404, 404, 404]],
      ["createMyChannels: test", (who) => myChannels().test(who, randomUUID()), [404, 404, 404, 404]],
      ["workflowTaskIds", (who) => workflow.workflowTaskIds(who, "unassigned", { orm }), ["nothing", "answered", "answered", "nothing"]],
      ["workflowSummaries", async (who) => [...(await workflow.workflowSummaries(who, [owned.localId], { orm })).keys()], ["nothing", "answered", "answered", "nothing"]],
    ];

    it.each(CALLS)("%s answers people by their grants, and nobody who was deactivated", async (_name, call, [none, read, operate, foreign]) => {
      expect(await outcome(() => call(nobody))).toBe(none);
      expect(await outcome(() => call(reader))).toBe(read);
      expect(await outcome(() => call(operator))).toBe(operate);
      expect(await outcome(() => call(foreignAdmin))).toBe(foreign);
      const former = await person("former", "admin"); await membership(former, { enabled: false });
      expect(await outcome(() => call(former))).toBe(401);
      await membership(former, { enabled: true });
    });

    const COVERED = { "ag-ui": agUi, "agent-extensions": agentExtensions, artifacts, audit, "channels/approvals": channelsApprovals, "channels/delivery": channelsDelivery, "channels/health": channelsHealth, "channels/inbox": channelsInbox, "channels/my-channels": channelsMine, "channels/ports": channelsPorts, "channels/settings": channelsSettings, "channels/webhook": channelsWebhook, "channels/wiring": channelsWiring, commands, decisions, discovery, "discovery-cursors": discoveryCursors, freshness, inbox, "notification-delivery": notificationDelivery,
      notifications, "projection-rebuild": projectionRebuild, push, reconciliation, subscriptions, "task-history": taskHistory, "task-persistence": taskPersistence, workflow };
    const ELSEWHERE = [
      // Covered by their own tests: people and agents under administration.
      "access-administration", "agent-discovery", "agent-registry", "agent-settings", "extended-card",
      // Nobody is known yet, or no person's data is involved.
      "identity", "sign-in", "rate-limit", "channels/config", "channels/list", "agent-credentials", "approval-policy", "artifact-store", "command-limits", "deployment", "health", "maintenance", "metrics", "push-config", "runtime-config", "schema-wait", "worker-report",
      // Parts of the functions in the table.
      "access", "agent-approvals", "reviewers", "shared-ports"];
    it("belongs to a file that the test below looks at, or that is listed here", async () => {
      const files = (await readdir("src/server/runtime", { recursive: true })).filter((name) => name.endsWith(".ts") && !name.includes(".test.")).map((name) => name.replaceAll("\\", "/").replace(/\.ts$/, ""));
      expect(files.filter((name) => !(name in COVERED) && !ELSEWHERE.includes(name))).toEqual([]);
    });

    it("is in the table above, or acts for Taskbay itself, or touches no data", () => {
      const ITSELF = ["createCommandDispatcher", "createSubscriptionWorker", "createTaskObserver", "createPushWorker", "receivePush", "createReconciliationWorker", "createProjectionRebuilder", "createFreshnessDispatcher",
        "startAutomaticDiscovery", "ensureDiscoveryCursorsFor", "ensureAutomaticDiscoveryCursors", "createNotificationFanout", "createNotificationDelivery", "channelWiring", "channelInbox", "receiveChannelRequest", "createChannelDelivery", "createChannelHealth", "deleteOldMessages"];
      // Act for the person a link belongs to; see the test below.
      const BY_LINK = ["channelPorts", "channelUnitOfWork"];
      // Units of work and ports are covered through the services built on them; the rest are pure.
      const PARTS = ["decisionPorts", "decisionUnitOfWork", "auditUnitOfWork", "compatibilityCommandKey", "agUiEnabled", "understoodExtensions", "sidebandExtensionUris",
        "parseBody", "toAction", "requestView", "revisionView", "decisionView", "executionView", "detailView", "parseAuditQuery", "auditView", "auditCsv", "csvCell", "inboxView", "TaskHistoryError",
        "workflowUnitOfWork", "parseWorkflowBody", "assignmentView", "eventView", "noteView", "policyView", "discoveryPolicy", "runtimeFreshness", "resetNotificationChannelForTests", "channelAdapters",
        "parseChannelKind", "operatorWebhook", "mayCall", "hasWebhook", "webhookOf", "webhookTarget", "webhookWatch", "webhookCounts", "parseLinkId"];
      const exported = Object.values(COVERED).flatMap((module) => Object.entries(module).filter(([, value]) => typeof value === "function").map(([name]) => name));
      const known = new Set([...CALLS.map(([name]) => name.split(":")[0]), ...ITSELF, ...BY_LINK, ...PARTS]);
      expect([...new Set(exported)].filter((name) => !known.has(name))).toEqual([]);
    });
  });

  it("reads a card for the person its link belongs to, as they are now, and makes nobody else act", async () => {
    const store = channelStore(orm, org), slack = await store.channel("slack"), open = await request(admin, task.localId), former = await person("unlinked", "admin"), now = new Date();
    const seenBy = async (who: PersonActor) => {
      const to = { channelId: slack.id, accountId: await store.linked(slack.id, who.membershipId, `U-${who.membershipId}`) };
      if (who === former) await membership(former, { enabled: false });
      const delivery: DeliveryRecord = { ...store.card(to, open.id), id: randomUUID(), clickKey: randomUUID(), status: "pending", priority: 1, wanted: 1, shown: null, messages: [], reply: null, attempts: 0, errorCode: null, sentAt: null, createdAt: now, updatedAt: now };
      return channelsPorts.channelUnitOfWork({ orm }).run(async (ports) => ({ card: await ports.cardFacts(delivery, now), acts: await ports.person(org, who.membershipId, "slack") }));
    };
    expect(await seenBy(operator)).toMatchObject({ card: { person: { why: null }, agent: { name: "Agent" } }, acts: { membershipId: operator.membershipId, userId: operator.userId, role: "operator", surface: "slack" } });
    expect(await seenBy(reader)).toMatchObject({ card: { person: { why: "You can read this, but not decide it." } } });
    // Nothing about the request, not even the name of the agent.
    const others = [await seenBy(nobody), await seenBy(former), await seenBy(foreignAdmin)];
    for (const { card } of others) expect(card).toMatchObject({ person: null, agent: { name: "", shareAction: "never" }, decided: null });
    expect(others.map(({ acts }) => acts?.membershipId)).toEqual([nobody.membershipId, undefined, undefined]);
  });

  it("lets Taskbay itself neither send, decide nor read an inbox", async () => {
    const system = systemActor("command-dispatch");
    const before = await orm.em.fork().count(TaskCommandEntity, {});
    // @ts-expect-error A system actor is not a person.
    expect(await outcome(() => commands.acceptCommand(system, agentId, { text: "Hi" }, randomUUID(), options()))).toBe(403);
    const pending = await request(admin, task.localId);
    await expect(decisions.decisionUnitOfWork(options()).run(system, async (ports) => ports.requireOperate(agentId, null))).rejects.toMatchObject({ status: 403 });
    await expect(decisions.decisionUnitOfWork(options()).run(system, (ports) => decisions.standings(ports, [pending]))).rejects.toMatchObject({ status: 403 });
    await expect(decisions.decisionUnitOfWork(options()).run(system, (ports) => ports.acceptCommand({ organizationId: org, agentId, tenant: "", skillId: null, idempotencyKey: randomUUID(), messageId: "m",
      taskRemoteId: "shared", contextId: null, text: "Yes", approval: { requestId: pending.id, decisionId: randomUUID(), revision: 1, revisionDigest: "d" } }))).rejects.toMatchObject({ status: 403 });
    expect(await orm.em.fork().count(TaskCommandEntity, {})).toBe(before);
    await expect(workflow.workflowUnitOfWork({ orm }).run(system, async (ports) => ports.requireOperate(agentId, null))).rejects.toMatchObject({ status: 403 });
    // @ts-expect-error The same for owning work.
    expect(await outcome(() => work().claim(system, task.localId))).toBe(403);
  });

  it("records who sent a message, how they came in and which task it is about", async () => {
    const throughAgUi = personActor(operator, "ag-ui");
    const reply = await commands.acceptCommand(throughAgUi, agentId, { text: "Hi", taskId: "free" }, randomUUID(), options());
    expect(await command(reply.id)).toMatchObject({ actorUserId: operator.userId, taskId: free.localId });
    expect(await fact(`command:${reply.id}`)).toMatchObject({ action: "task.send.accepted", actorUserId: operator.userId, surface: "ag-ui", agentId, taskId: free.localId });

    const pending = await request(admin, task.localId);
    const decided = await decide(operator, pending.id, "approve");
    if (decided.kind !== "decided") throw new Error("Not decided.");
    expect(await fact(`decision-requested:${pending.id}`)).toMatchObject({ actorUserId: admin.userId, surface: "web", agentId, taskId: task.localId });
    expect(await fact(`decision:${decided.decision.id}`)).toMatchObject({ action: "decision.approve", actorUserId: operator.userId, surface: "web", agentId, taskId: task.localId });
    // The approved text is a message like any other, sent by the person who approved it.
    expect(await fact(`command:${decided.execution!.commandId}`)).toMatchObject({ actorUserId: operator.userId, taskId: task.localId, dataJson: { approvalRequestId: pending.id } });
    expect(await command(decided.execution!.commandId)).toMatchObject({ actorUserId: operator.userId, taskId: task.localId });
    // What nobody in particular did is Taskbay's own act, with its reason.
    const late = await request(admin, task.localId);
    const tomorrow = new DecisionService(decisions.decisionUnitOfWork(options()), { now: () => new Date(Date.now() + 24 * HOUR) });
    expect(await tomorrow.decide({ principal: operator, requestId: late.id, outcome: "approve", rationale: "", expectedRevision: 1, idempotencyKey: randomUUID() })).toMatchObject({ kind: "refused", reason: "expired" });
    expect(await fact(`decision-expired:${late.id}`)).toMatchObject({ actorType: "system", actorUserId: null, dataJson: { reason: "decision-sweep" }, taskId: task.localId });
  });

  it("links a message to the task it named, else to the one that answered", async () => {
    while (await dispatch({ message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "Noted" }] } })) { /* Empty the queue. */ }
    const named = await commands.acceptCommand(operator, agentId, { text: "Hi", taskId: "free" }, randomUUID(), options());
    await dispatch({ message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "A plain answer" }] } });
    expect(await command(named.id)).toMatchObject({ status: "succeeded", taskId: free.localId });
    const other = await commands.acceptCommand(operator, agentId, { text: "Hi", taskId: "free" }, randomUUID(), options());
    await dispatch(working("another-task"));
    expect(await command(other.id)).toMatchObject({ status: "succeeded", taskId: free.localId });
    // The previous release stored no link. What it accepted still belongs to the named task when it is sent after the upgrade.
    for (const answer of [{ message: { messageId: randomUUID(), role: "ROLE_AGENT", parts: [{ text: "Another plain answer" }] } }, working("yet-another-task")]) {
      const older = await commands.acceptCommand(operator, agentId, { text: "Hi", taskId: "free" }, randomUUID(), options());
      await orm.em.fork().nativeUpdate(TaskCommandEntity, { id: older.id }, { taskId: null });
      await dispatch(answer);
      expect(await command(older.id)).toMatchObject({ status: "succeeded", taskId: free.localId });
    }
    const first = await commands.acceptCommand(operator, agentId, { text: "Hi" }, randomUUID(), options());
    expect((await command(first.id)).taskId).toBeNull();
    await dispatch(working("new-task"));
    expect((await command(first.id)).taskId).toBe((await orm.em.fork().findOneOrFail(TaskEntity, { remoteTaskId: "new-task" })).id);
  });

  it("keeps an accepted key accepted", async () => {
    const scoped = await person("scoped", "operator"); await grant(scoped, "operate", "public");
    const send = (who: PersonActor, input: object, key: string) => commands.acceptCommand(who, agentId, input, key, options());
    const bounded = await send(scoped, { text: "Hi", skillId: "public" }, "bounded");
    expect(bounded.skillId).toBe("public");
    expect((await send(scoped, { text: "Hi", skillId: "public" }, "bounded")).id).toBe(bounded.id);
    // The skill is part of the content.
    for (const input of [{ text: "Hi" }, { text: "Hi", skillId: "other" }, { text: "Bye", skillId: "public" }]) await expect(send(admin, input, "bounded")).rejects.toMatchObject({ status: 409 });

    const target = await observe(working("ending"), "public");
    const reply = await send(scoped, { text: "Hi", taskId: "ending" }, "reply");
    const stop = await send(scoped, { action: "cancelTask", taskId: "ending" }, "stop");
    await observe(working("ending", "TASK_STATE_COMPLETED"), "public");
    expect((await send(scoped, { text: "Hi", taskId: "ending" }, "reply"))).toMatchObject({ id: reply.id, taskId: target.localId });
    expect((await send(scoped, { action: "cancelTask", taskId: "ending" }, "stop")).id).toBe(stop.id);
    await expect(send(scoped, { text: "Hi", taskId: "ending" }, "too-late")).rejects.toMatchObject({ status: 409, kind: "task_terminal" });
    await expect(send(scoped, { text: "Something else", taskId: "ending" }, "reply")).rejects.toMatchObject({ status: 409 });
    expect(await orm.em.fork().count(SecurityAuditEntity, { eventKey: `command:${reply.id}` })).toBe(1);
    // It answers only people who may still operate what it addressed, and says no more than that.
    for (const who of [nobody, reader]) await expect(send(who, { text: "Hi", taskId: "ending" }, "reply")).rejects.toMatchObject({ status: 403 });
    // A key that cannot be stored is refused before anything is looked up.
    for (const key of ["", "k".repeat(256)]) await expect(send(scoped, { text: "Hi", taskId: "no-such-task" }, key)).rejects.toMatchObject({ status: 400 });
  });

  it("ends an open stream when the person reading it is deactivated", async () => {
    const watcher = await person("watcher", "admin");
    while (await dispatch(working("queued"))) { /* Empty the queue. */ }
    const run = (await agUi.startAgUiRun(watcher, agentId, { threadId: "ctx-watched", runId: "watched", messages: [{ id: "m", role: "user", content: "Go" }] }, new AbortController().signal, options())).getReader();
    const next = async () => { const { done, value } = await run.read(); return done ? undefined : JSON.parse(new TextDecoder().decode(value).slice(6)) as { type: string; message?: string }; };
    expect(await next()).toMatchObject({ type: "RUN_STARTED" });
    await dispatch(working("watched"));
    expect(await next()).toMatchObject({ type: "STATE_SNAPSHOT" });
    await membership(watcher, { enabled: false });
    expect(await next()).toMatchObject({ type: "RUN_ERROR", message: "Sign in to continue." });
    expect(await next()).toBeUndefined();
  });

  it("ends an open stream of changes when the person reading it is deactivated", async () => {
    const watcher = await person("waiting", "viewer");
    const stream = (await freshness.openFreshness(watcher, new AbortController().signal, orm)).getReader();
    const next = async () => { const { value } = await stream.read(); return value && /event: (\w+)/.exec(new TextDecoder().decode(value))?.[1]; };
    expect(await next()).toBe("ready");
    await freshness.runtimeFreshness().publish(org);
    expect(await next()).toBe("freshness");
    await membership(watcher, { enabled: false });
    await freshness.runtimeFreshness().publish(org);
    expect(await next()).toBeUndefined();
  });

  it("gives a demoted person only the role they hold now", async () => {
    const demoted = await person("demoted", "admin");
    const assigned = await request(admin, task.localId, { assignedMembershipId: operator.membershipId });
    await membership(demoted, { role: "operator" }); await grant(demoted, "operate");
    // Only an administrator may approve what is assigned to someone else.
    await expect(decide(demoted, assigned.id, "approve")).rejects.toMatchObject({ status: 403 });
    await expect(audit.createAuditService({ orm }).page(demoted, { limit: 5 })).rejects.toMatchObject({ status: 403 });
    await expect(notifications.channelStatus(demoted, { orm })).rejects.toMatchObject({ status: 403 });
    // Nor release or save rules as one.
    await expect(work().release(demoted, owned.localId)).rejects.toMatchObject({ status: 403 });
    await expect(work().setPolicy(demoted, { agentId: null, targetMembershipId: demoted.membershipId, enabled: true })).rejects.toMatchObject({ status: 403 });
    await expect(workflow.listPolicies(demoted, { orm })).rejects.toMatchObject({ status: 403 });
    await membership(demoted, { role: "viewer" });
    for (const act of [() => work().claim(demoted, task.localId), () => commands.acceptCommand(demoted, agentId, { text: "Hi" }, randomUUID(), options()), () => decide(demoted, assigned.id),
      () => audit.recordCancelRelatedAudit(demoted, task.localId, { runId: randomUUID(), requested: 1, canceled: 1, refused: 0, failed: 0 }, { orm })]) await expect(act()).rejects.toMatchObject({ status: 403 });
    expect((await orm.em.fork().findOneOrFail(DecisionRequestEntity, { id: assigned.id })).status).toBe("pending");
  });

  it("does not close a request because its reviewer cannot see the task", async () => {
    const scoped = await person("reviewer", "operator"); await grant(scoped, "operate", "public");
    const moved = await observe(working("moved"), "public");
    const pending = await request(admin, moved.localId);
    await orm.em.fork().nativeUpdate(TaskEntity, { id: moved.localId }, { skillId: "other" });
    await expect(decide(scoped, pending.id, "approve")).rejects.toMatchObject({ status: 404 });
    expect((await orm.em.fork().findOneOrFail(DecisionRequestEntity, { id: pending.id })).status).toBe("pending");
    expect(await decide(scoped, pending.id)).toMatchObject({ kind: "decided", request: { status: "rejected" } });
  });

  it("stores what an agent reports in full, whoever is signed in", async () => {
    const view = await observe(working("reported"));
    expect(await orm.em.getConnection().execute("select (select count(*)::int from task_subscriptions where task_id = ?) as followed, (select count(*)::int from sync_cursors where task_id = ?) as checked",
      [view.localId, view.localId])).toEqual([{ followed: 1, checked: 1 }]);
  });

  it("loads a person's grants once for one task", async () => {
    const queries: string[] = [];
    const spy = vi.spyOn(orm.config.getLogger(), "logQuery").mockImplementation(({ query }) => { if (query) queries.push(query); });
    try { await taskPersistence.withTaskQueries(operator, (tasks, id) => tasks.detail(id, task.localId), orm, store); } finally { spy.mockRestore(); }
    expect(queries.filter((query) => query.includes("tasks")).length).toBeGreaterThan(1);
    for (const table of ["access_grants", "team_memberships", "memberships"]) expect(queries.filter((query) => query.includes(`from "${table}"`)), table).toHaveLength(1);
  });

  it("keeps an administrator to their organization, in every repository read", async () => {
    const bound = async (who: PersonActor) => createPersistenceRepositories(orm.em.fork(), await accessFor(orm.em.fork(), who));
    const theirs = await bound(foreignAdmin); const own = await bound(admin);
    const identity = { organizationId: org, agentId, tenant: "", remoteTaskId: "shared" };
    expect(await theirs.tasks.findById(org, task.localId)).toBeUndefined(); expect(await own.tasks.findById(org, task.localId)).toBeDefined();
    expect(await theirs.tasks.findByRemoteIdentity(identity)).toBeUndefined(); expect(await own.tasks.findByRemoteIdentity(identity)).toBeDefined();
    expect(await theirs.tasks.listByOrganization(org, { limit: 5 })).toEqual([]);
  });

  it("records what a person or Taskbay itself did to a task, with its agent", async () => {
    const mine = await observe(working("mine"));
    const events = (kind: string) => orm.em.fork().findOneOrFail(TaskAssignmentEventEntity, { taskId: mine.localId, kind: kind as "claimed" });
    await work().claim(operator, mine.localId); await work().setDue(operator, mine.localId, new Date(Date.now() + HOUR));
    const note = await work().addNote(operator, mine.localId, { body: "Secret", noteKey: randomUUID() });
    const about = { agentId, taskId: mine.localId };
    expect(await fact(`task-workflow:${(await events("claimed")).id}`)).toMatchObject({ ...about, action: "task.claimed", actorUserId: operator.userId, surface: "web", dataJson: null });
    expect(await fact(`task-note:${note.id}`)).toMatchObject({ ...about, action: "task.note_added", actorUserId: operator.userId, dataJson: null });
    const policy = await work().setPolicy(admin, { agentId, targetMembershipId: admin.membershipId, enabled: true });
    expect(await orm.em.fork().findOneOrFail(SecurityAuditEntity, { targetId: policy.id })).toMatchObject({ action: "escalation.policy_saved", agentId, actorUserId: admin.userId, dataJson: { enabled: true, targetMembershipId: admin.membershipId } });
    const tomorrow = new TaskWorkflowService(workflow.workflowUnitOfWork({ orm }), { now: () => new Date(Date.now() + 24 * HOUR) });
    expect(await tomorrow.sweepEscalations()).toBeGreaterThan(0);
    expect(await fact(`task-workflow:${(await events("escalated")).id}`)).toMatchObject({ ...about, actorType: "system", actorUserId: null, surface: null, dataJson: { reason: "escalation-sweep" } });

    const gateway = { list: async () => ({ tasks: [], nextPageToken: "" }), get: async () => working("found") };
    const { localId } = await discovery.trackRemoteTask(operator, agentId, { taskId: "found" }, { ...options(), gateway });
    expect(await fact(`track:${localId}`)).toMatchObject({ action: "task.discovery.tracked", targetId: localId, agentId, taskId: localId, actorUserId: operator.userId, surface: "web" });
  });

  it("neither shows nor stores what an agent answers after the person lost access", async () => {
    for (const change of [{ enabled: false, status: 401 }, { role: "viewer", status: 403 }]) {
      const leaving = await person(`leaving-${change.status}`, "operator"); await grant(leaving, "operate");
      const leave = async <T>(answer: T) => { const { status, ...rest } = change; void status; await membership(leaving, rest); return answer; };
      const gateway = { list: () => leave({ tasks: [], nextPageToken: "" }), get: () => leave(working("after")) };
      await expect(discovery.browseRemoteTasks(leaving, agentId, {}, { ...options(), gateway })).rejects.toMatchObject({ status: change.status });
      await membership(leaving, { role: "operator", enabled: true });
      await expect(discovery.trackRemoteTask(leaving, agentId, { taskId: "after" }, { ...options(), gateway })).rejects.toMatchObject({ status: change.status });
      expect(await orm.em.fork().count(TaskEntity, { remoteTaskId: "after" })).toBe(0);
    }
  });

  it("does not store a task for someone who lost access while its files were saved", async () => {
    const leaving = await person("leaving-late", "operator"); await grant(leaving, "operate");
    const answer: JsonValue = { task: { id: "with-file", contextId: "ctx", status: { state: "TASK_STATE_WORKING" }, artifacts: [{ artifactId: "file", parts: [{ raw: Buffer.from("content").toString("base64"), mediaType: "text/plain" }] }] } };
    const put = store.put.bind(store); let saved = 0;
    const spy = vi.spyOn(store, "put").mockImplementation(async (...file) => { saved += 1; await membership(leaving, { enabled: false }); return put(...file); });
    const gateway = { list: async () => ({ tasks: [], nextPageToken: "" }), get: async () => answer };
    try {
      await expect(discovery.trackRemoteTask(leaving, agentId, { taskId: "with-file" }, { ...options(), gateway })).rejects.toMatchObject({ status: 401 });
    } finally { spy.mockRestore(); }
    expect(saved).toBeGreaterThan(0);
    expect(await orm.em.fork().count(TaskEntity, { remoteTaskId: "with-file" })).toBe(0);
  });

  it("refuses an escalation rule for an agent the organization does not have", async () => {
    const rule = (who: PersonActor, id: string) => work().setPolicy(who, { agentId: id, targetMembershipId: who.membershipId, enabled: true });
    await expect(rule(foreignAdmin, agentId)).rejects.toMatchObject({ status: 404 });
    await expect(rule(admin, randomUUID())).rejects.toMatchObject({ status: 404 });
    expect(await orm.em.fork().count(SecurityAuditEntity, { action: "escalation.policy_saved", organizationId: foreignAdmin.organizationId, agentId })).toBe(0);
  });
}

describe("who is acting decides, on PGlite", () => suite((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })));
const url = process.env.A2A_TEST_POSTGRES_URL;
if (url && !decodeURIComponent(new URL(url).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
describe.skipIf(!url)("who is acting decides, on PostgreSQL", () => suite(() => ({ profile: "postgresql", url: url! })));
