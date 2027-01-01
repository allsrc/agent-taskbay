import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";
import { DatabaseAuditLog } from "./audit-log";
import { createPersistenceRepositories } from "./repositories";
import { DatabaseIdentityRepository, provisionIdentity } from "./identity-repository";
import { MembershipEntity, UserEntity, UserSessionEntity, LoginAttemptEntity, SecurityAuditEntity } from "./entities";
import { tokenHash, opaqueToken, sealFlow } from "../auth/oidc";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import type { Principal } from "../../application/ports/identity";
import { personActor, systemActor } from "../../application/ports/actor";
import { acceptCommand, readCommand } from "../../runtime/commands";
import { withTaskQueries } from "../../runtime/task-persistence";
import { FilesystemArtifactStore } from "../blob/filesystem-artifact-store";
import { bootstrapDefaultLocalOrganization } from "./default-organization";

async function contract(config: DatabaseConfig, directory: string) {
  let orm = await createDatabaseOrm(config);
  const store = new FilesystemArtifactStore(join(directory, "artifacts"));
  const identities = () => new DatabaseIdentityRepository(orm.em.fork());
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const org = await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations);
    const agents = new DatabaseAgentRegistry({ orm, environmentUrls: () => [], legacyFilePath: join(directory, "absent") });
    const registry = agents.as(systemActor("provisioning"));
    const agent = await registry.add("https://fixture.example.test/card");
    const view = { localId: randomUUID() };
    await orm.em.getConnection().execute(
      "insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, kind, state, created_at, updated_at) values (?, ?, ?, '', 'retained', 'task', 'TASK_STATE_WORKING', now(), now())",
      [view.localId, org.id, agent.id]);
    expect(await orm.migrator.checkSchema()).toBe(false);
    const foreign = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "foreign",
      name: "Foreign", createdAt: new Date(), updatedAt: new Date() });
    const input = { issuer: "https://idp.example.test", subject: "subject", displayName: "Operator", organizationId: org.id, role: "admin" as const };
    const [admin, duplicate] = await Promise.all([provisionIdentity(orm.em.fork(), input), provisionIdentity(orm.em.fork(), input)]);
    expect(admin).toEqual(duplicate);
    const web = (principal: Principal) => personActor(principal, "web");
    expect((await withTaskQueries(web(admin), (q, id) => q.detail(id, view.localId), orm))?.taskId).toBe("retained");
    expect(await orm.em.fork().count(UserEntity, {})).toBe(1);
    expect(await identities().resolveExternal(input.issuer, input.subject, "foreign")).toBeUndefined();
    expect(await identities().resolveExternal("https://other-idp.example.test", input.subject, "local")).toBeUndefined();
    expect(await identities().resolveExternal(input.issuer, "unknown", "local")).toBeUndefined();
    const outsider = await provisionIdentity(orm.em.fork(), { ...input, subject: "outside", organizationId: foreign.id, role: "operator" });
    const viewer = await provisionIdentity(orm.em.fork(), { ...input, subject: "viewer", role: "viewer" });
    const token = opaqueToken(); const expiry = new Date(Date.now() + 60_000);
    const signedIn = async () => (await orm.em.fork().findOneOrFail(MembershipEntity, { id: admin.membershipId })).signedInAt ?? null;
    expect(await signedIn()).toBeNull();
    await identities().createSession(tokenHash(token), admin, expiry);
    const since = await signedIn();
    expect(Date.now() - since!.getTime()).toBeLessThan(60_000);
    expect(await identities().resolveSession(tokenHash(token), new Date())).toEqual(admin);
    expect(await identities().resolveSession(tokenHash(token), expiry)).toBeUndefined();
    expect(await identities().resolveSession(tokenHash(opaqueToken()), new Date())).toBeUndefined();
    expect((await orm.em.fork().findOneOrFail(UserSessionEntity, { tokenHash: tokenHash(token) })).tokenHash).not.toBe(token);
    const login = opaqueToken();
    const encrypted = await sealFlow({ state: "state", nonce: "nonce", verifier: "must-stay-private", returnTo: "/tasks" }, Buffer.alloc(32, 7));
    await identities().saveLogin(tokenHash(login), encrypted, expiry);
    expect(JSON.stringify(await orm.em.fork().find(LoginAttemptEntity, {}))).not.toContain("must-stay-private");
    // Reading an attempt does not use it up. Using it up works once.
    for (let read = 0; read < 2; read++) expect(await identities().readLogin(tokenHash(login), new Date())).toEqual({ encryptedFlow: encrypted, expired: false });
    const consumed = await Promise.all([identities().consumeLogin(tokenHash(login)), identities().consumeLogin(tokenHash(login))]);
    expect(consumed.sort()).toEqual([false, true]);
    await identities().saveLogin(tokenHash(login), encrypted, new Date(0));
    expect(await identities().readLogin(tokenHash(login), new Date())).toEqual({ encryptedFlow: encrypted, expired: true });
    expect(await identities().consumeLogin(tokenHash(login))).toBe(true);
    expect(await identities().readLogin(tokenHash(login), new Date())).toBeUndefined();
    // Two first sign-ins at once, on two replicas, add the current name of a person once.
    const renamed = { issuer: input.issuer, subject: "viewer-object-id", formerSubject: "viewer" };
    const firstSignIn = () => orm.em.fork().transactional(async (tx) => {
      const [member, ...others] = await new DatabaseIdentityRepository(tx).resolveSignIn(renamed, "local");
      expect(others).toEqual([]); expect(member).toEqual(viewer);
      return new DatabaseIdentityRepository(tx).addSubject(renamed, member.userId);
    });
    expect((await Promise.all([firstSignIn(), firstSignIn()])).sort()).toEqual([false, true]);
    expect(await identities().resolveExternal(renamed.issuer, renamed.subject, "local")).toEqual(viewer);
    // Added again under the current name: both are returned, so the caller can refuse.
    const twin = await provisionIdentity(orm.em.fork(), { ...input, subject: "outside-object-id", displayName: "Twin", role: "viewer" });
    const first = await provisionIdentity(orm.em.fork(), { ...input, subject: "outside-sub", displayName: "First", role: "viewer" });
    expect(await orm.em.fork().transactional((tx) => new DatabaseIdentityRepository(tx).resolveSignIn({ issuer: input.issuer, subject: "outside-object-id", formerSubject: "outside-sub" }, "local"))).toEqual([twin, first]);
    const command = await acceptCommand(web(admin), agent.id, { text: "Start" }, "one", { orm, store });
    await acceptCommand(web(admin), agent.id, { text: "Start" }, "one", { orm, store });
    expect(await orm.em.fork().count(SecurityAuditEntity, { eventKey: `command:${command.id}` })).toBe(1);
    const audit = await orm.em.fork().findOneOrFail(SecurityAuditEntity, { eventKey: `command:${command.id}` });
    expect(audit.actorUserId).toBe(admin.userId); expect(audit.organizationId).toBe(org.id);
    expect(audit.action).toBe("task.send.accepted");
    await expect(acceptCommand(web(viewer), agent.id, { text: "Forbidden" }, "denied", { orm, store })).rejects.toMatchObject({ status: 403 });
    await expect(acceptCommand(web(outsider), agent.id, { text: "Foreign" }, "foreign", { orm, store })).rejects.toMatchObject({ status: 404 });
    expect(await readCommand(web(outsider), command.id, orm)).toBeUndefined();
    expect(await withTaskQueries(web(outsider), (q, id) => q.detail(id, view.localId), orm)).toBeUndefined();
    expect(await withTaskQueries(web(outsider), (q, id) => q.contentPage(id), orm)).toEqual({ tasks: [], next: null });
    expect(await agents.as(web(outsider)).get(agent.id)).toBeUndefined();
    expect(await agents.as(web(outsider)).list()).toEqual([]);
    await expect(agents.as(web(outsider)).add("https://forbidden.example.test")).rejects.toMatchObject({ status: 403 });
    const binary = await store.put(org.id, Buffer.from("private"));
    expect(await store.get(foreign.id, binary.digest)).toBeUndefined();
    // Audit failure/transaction rollback cannot leave accepted unaudited work.
    await expect(orm.em.fork().transactional(async (tx) => {
      await new DatabaseAuditLog(tx).append(org.id, web(admin), { action: "agent.removed", targetId: agent.id });
      throw new Error("rollback");
    })).rejects.toThrow("rollback");
    expect(await orm.em.fork().count(SecurityAuditEntity, { action: "agent.removed" })).toBe(0);
    // Identity map refresh observes membership/user revocation immediately.
    const persistent = identities();
    expect(await persistent.resolveSession(tokenHash(token), new Date())).toEqual(admin);
    await orm.em.fork().nativeUpdate(MembershipEntity, { id: admin.membershipId }, { enabled: false });
    expect(await persistent.resolveSession(tokenHash(token), new Date())).toBeUndefined();
    await orm.em.fork().nativeUpdate(MembershipEntity, { id: admin.membershipId }, { enabled: true, role: "viewer" });
    expect((await persistent.resolveSession(tokenHash(token), new Date()))?.role).toBe("viewer");
    await orm.em.fork().nativeUpdate(UserEntity, { id: admin.userId }, { enabled: false });
    expect(await persistent.resolveSession(tokenHash(token), new Date())).toBeUndefined();
    await orm.em.fork().nativeUpdate(UserEntity, { id: admin.userId }, { enabled: true });
    await orm.close(true); orm = await createDatabaseOrm(config);
    expect((await identities().resolveSession(tokenHash(token), new Date()))?.role).toBe("viewer");
    await identities().revokeSession(tokenHash(token));
    expect(await signedIn(), "signing out changes nothing about when somebody signed in").toEqual(since);
    expect(await identities().resolveSession(tokenHash(token), new Date())).toBeUndefined();
    expect(await orm.migrator.checkSchema()).toBe(false);
  } finally { await orm.close(true); }
}
async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-identity-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
describe("SEC-001/004/AUD-001 PGlite identity", () => {
  it("verifies sessions, one-use login, membership roles, scoped runtime reads/writes, audit and migration/restart", async () => {
    await temporary((directory) => contract({ profile: "pglite", dataDir: join(directory, "db") }, directory));
  });
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("TST-001 PostgreSQL identity", () => {
  it("passes the same identity and security contract", async () => {
    await temporary((directory) => contract({ profile: "postgresql", url: postgresUrl! }, directory));
  });
});
