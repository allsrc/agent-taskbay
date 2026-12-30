import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { personActor, systemActor, type Actor } from "../../application/ports/actor";
import { AuthenticationError, AuthorizationError, type OrganizationRole, type Principal } from "../../application/ports/identity";
import { accessFor } from "../../runtime/access";
import { sharedPorts } from "../../runtime/shared-ports";
import { withPrincipal } from "../auth/principal-context";
import { DatabaseAuditLog } from "./audit-log";
import type { DatabaseConfig } from "./config";
import { AccessGrantEntity, AgentEntity, MembershipEntity, SecurityAuditEntity, TaskEntity, UserEntity } from "./entities";
import { DatabaseIdentityRepository, provisionIdentity } from "./identity-repository";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";
import { taskFilter } from "./security-repository";

async function verifyAccess(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const now = new Date();
    const organization = async (slug: string) => (await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug, name: slug, createdAt: now, updatedAt: now })).id;
    const [org, foreign] = [await organization("org"), await organization("foreign")];
    const agent = async (organizationId: string, name: string) => {
      const em = orm.em.fork(); const row = em.create(AgentEntity, { id: randomUUID(), organizationId, cardUrl: `https://${name}.example.test/card`, source: "managed", enabled: true, createdAt: now, updatedAt: now } as AgentEntity);
      await em.flush(); return row.id;
    };
    const [granted, hidden, other] = [await agent(org, "granted"), await agent(org, "hidden"), await agent(foreign, "other")];
    const task = async (organizationId: string, agentId: string, skillId: string | null) => {
      const id = randomUUID();
      await orm.em.getConnection().execute("insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, kind, state, skill_id, created_at, updated_at) values (?, ?, ?, '', ?, 'task', 'TASK_STATE_WORKING', ?, now(), now())",
        [id, organizationId, agentId, id, skillId]);
      return id;
    };
    const [open, skilled, secret, outside] = [await task(org, granted, null), await task(org, granted, "skill"), await task(org, hidden, null), await task(foreign, other, null)];
    const person = (subject: string, role: OrganizationRole, organizationId = org) => provisionIdentity(orm.em.fork(), { issuer: "https://idp.example.test", subject, displayName: subject, organizationId, role });
    const [admin, operator, nobody, outsider] = [await person("admin", "admin"), await person("operator", "operator"), await person("nobody", "viewer"), await person("outsider", "admin", foreign)];
    const grant = async (principal: Principal, skillId: string | null) => { const em = orm.em.fork();
      em.create(AccessGrantEntity, { id: randomUUID(), organizationId: org, subjectType: "membership", subjectId: principal.membershipId, agentId: granted, skillId, permission: "operate", enabled: true }); await em.flush(); };
    await grant(operator, "skill");
    const seen = async (actor: Actor) => { const em = orm.em.fork(); return (await em.find(TaskEntity, taskFilter(await accessFor(em, actor)))).map((row) => row.id).sort(); };

    // What each actor sees. An administrator stops at the organization; only Taskbay itself does not.
    expect(await seen(personActor(admin, "web"))).toEqual([open, skilled, secret].sort());
    expect(await seen(personActor(outsider, "web"))).toEqual([outside]);
    expect(await seen(personActor(operator, "web"))).toEqual([skilled]);
    expect(await seen(personActor(nobody, "web"))).toEqual([]);
    expect(await seen(systemActor("reconciliation"))).toEqual([open, skilled, secret, outside].sort());

    // Repositories bound to an access apply it, whoever else may be signed in.
    const bound = async (actor: Actor) => { const em = orm.em.fork(); const access = await accessFor(em, actor); return { tasks: createPersistenceRepositories(em, access).tasks, shared: sharedPorts(em, access) }; };
    const theirs = await bound(personActor(operator, "web"));
    await withPrincipal(admin, async () => {
      expect((await theirs.tasks.listByOrganization(org, { limit: 10 })).map((row) => row.id)).toEqual([skilled]);
      expect(await theirs.tasks.findById(org, secret)).toBeUndefined();
      expect(await theirs.shared.canRead(operator, hidden, null)).toBe(false); expect(await theirs.shared.canRead(operator, granted, "skill")).toBe(true);
      await theirs.shared.requireOperate(operator, granted, "skill"); await expect(theirs.shared.requireOperate(operator, granted, null)).rejects.toThrow(AuthorizationError);
    });
    // Without one, the person signed in behind the scenes still decides.
    expect((await withPrincipal(operator, () => createPersistenceRepositories(orm.em.fork()).tasks.listByOrganization(org, { limit: 10 }))).map((row) => row.id)).toEqual([skilled]);

    // Taskbay itself reads everything and sends nothing.
    const system = await accessFor(orm.em.fork(), systemActor("push"));
    expect(system.allows(granted, "read")).toBe(true); expect(system.allows(granted, "operate")).toBe(false); expect(system.discovers(hidden)).toBe(true);
    system.require(granted, "read"); expect(() => system.require(granted, "operate")).toThrow(AuthorizationError);

    // The stored role counts, not the one the actor was made with.
    const access = await accessFor(orm.em.fork(), personActor({ ...operator, role: "admin", displayName: "Someone else" }, "ag-ui"));
    expect(access.actor).toMatchObject({ role: "operator", displayName: "operator", surface: "ag-ui" });
    expect(access.allows(granted, "operate", "skill")).toBe(true); expect(access.allows(granted, "operate")).toBe(false);
    expect(() => access.require(granted, "read")).toThrow(AuthorizationError);
    const membership = async (change: Partial<{ role: string; enabled: boolean }>) => { await orm.em.fork().nativeUpdate(MembershipEntity, { id: operator.membershipId }, change); };
    await membership({ role: "viewer" });
    expect((await accessFor(orm.em.fork(), personActor(operator, "web"))).allows(granted, "operate", "skill")).toBe(false);
    // Disabled in either place, or not that person's membership: no access at all.
    const refused = (principal: Principal) => expect(accessFor(orm.em.fork(), personActor(principal, "web"))).rejects.toThrow(AuthenticationError);
    await membership({ enabled: false }); await refused(operator);
    await orm.em.fork().nativeUpdate(UserEntity, { id: nobody.userId }, { enabled: false }); await refused(nobody);
    await refused({ ...admin, userId: operator.userId }); await refused({ ...admin, organizationId: foreign }); await refused({ ...admin, membershipId: randomUUID() });
    await expect(accessFor(orm.em.fork(), { kind: "robot" } as unknown as Actor)).rejects.toThrow("Unknown kind of actor");

    // Audit entries say who, from where, about what.
    const em = orm.em.fork(); const log = new DatabaseAuditLog(em); const key = randomUUID();
    await log.append(org, personActor(admin, "ag-ui"), { action: "task.send.accepted", targetId: "t", eventKey: key, agentId: granted, taskId: open, data: { n: 1 } });
    await log.append(org, personActor(admin, "ag-ui"), { action: "task.send.accepted", targetId: "again", eventKey: key });
    await log.append(org, systemActor("command-dispatch"), { action: "task.send.held", targetId: "h", data: { errorKind: "approval_open" } });
    await log.append(org, { kind: "agent" }, { action: "decision.requested", targetId: "d" });
    await expect(log.append(foreign, personActor(admin, "web"), { action: "session.started", targetId: "x" })).rejects.toThrow("organization");
    // The older way in still writes, without the new facts.
    await new DatabaseIdentityRepository(em).appendAudit(admin, "session.ended", "old");
    const entry = async (targetId: string) => orm.em.fork().findOne(SecurityAuditEntity, { targetId });
    expect(await entry("t")).toMatchObject({ actorType: "user", actorUserId: admin.userId, surface: "ag-ui", agentId: granted, taskId: open, dataJson: { n: 1 } });
    expect(await entry("again")).toBeNull();
    expect(await entry("h")).toMatchObject({ actorType: "system", actorUserId: null, surface: null, dataJson: { errorKind: "approval_open", reason: "command-dispatch" } });
    expect(await entry("d")).toMatchObject({ actorType: "agent", actorUserId: null, surface: null, dataJson: null });
    expect(await entry("old")).toMatchObject({ actorType: "user", actorUserId: admin.userId, surface: null, agentId: null, taskId: null, dataJson: null });
    expect(await entry("x")).toBeNull();
  } finally { await orm.close(true); }
}

describe("access and the audit log", () => {
  it("follow the actor on PGlite", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "agent-taskbay-access-"));
    try { await verifyAccess({ profile: "pglite", dataDir }); } finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  const url = process.env.A2A_TEST_POSTGRES_URL;
  it.skipIf(!url)("follow the actor on PostgreSQL", () => verifyAccess({ profile: "postgresql", url: url! }));
});
