import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MikroORM } from "@mikro-orm/core";
import { describe, it, expect } from "vitest";
import { personActor, systemActor } from "../../application/ports/actor";
import type { OrganizationRole, Principal } from "../../application/ports/identity";
import { peopleService } from "../../runtime/access-administration";
import { opaqueToken, tokenHash } from "../auth/oidc";
import type { DatabaseConfig } from "./config";
import { bootstrapDefaultLocalOrganization } from "./default-organization";
import { ExternalIdentityEntity, MembershipEntity, SecurityAuditEntity, UserEntity, UserSessionEntity } from "./entities";
import { provisionIdentity, DatabaseIdentityRepository } from "./identity-repository";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";

const ISSUER = "https://idp.example.test";
const system = systemActor("provisioning");
const web = (principal: Principal) => personActor(principal, "web");

async function setUp(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
  await orm.migrator.up();
  const people = peopleService({ orm });
  const organization = async (slug: string) => (await createPersistenceRepositories(orm.em.fork()).organizations
    .getOrCreate({ id: randomUUID(), slug, name: slug, createdAt: new Date(), updatedAt: new Date() })).id;
  const person = (organizationId: string, subject: string, role: OrganizationRole) =>
    provisionIdentity(orm.em.fork(), { issuer: ISSUER, organizationId, subject, displayName: subject, role });
  const member = async (id: string) => { const { role, enabled } = await orm.em.fork().findOneOrFail(MembershipEntity, { id }); return { role, enabled }; };
  /** The audit facts about one membership, oldest first, without the ones that setting up wrote. */
  const facts = async (targetId: string) => (await orm.em.fork().find(SecurityAuditEntity, { targetId, action: { $ne: "identity.provisioned" } }, { orderBy: { createdAt: "asc" } }))
    .map(({ action, actorUserId, surface, dataJson }) => ({ action, actorUserId, surface, data: dataJson }));
  return { orm, people, organization, person, member, facts };
}
type Setup = Awaited<ReturnType<typeof setUp>>;

const refusal = (code: string, status = 409) => ({ name: "AccessAdminError", code, status });

async function contract({ orm, people, organization, person, member, facts }: Setup) {
  const org = (await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations)).id;
  const admin = await person(org, "admin", "admin"), ada = web(admin);
  const as = { actorUserId: admin.userId, surface: "web" };

  // Adding a person creates their account and is recorded with who did it, from where, and the role.
  const id = await people.add(ada, org, { issuer: ISSUER, subject: "  bo  ", displayName: " Bo ", role: "viewer" });
  const bo = await orm.em.fork().findOneOrFail(MembershipEntity, { id });
  expect([bo.role, bo.enabled]).toEqual(["viewer", true]);
  expect((await orm.em.fork().findOneOrFail(UserEntity, { id: bo.userId })).displayName).toBe("Bo");
  expect(await orm.em.fork().count(ExternalIdentityEntity, { issuer: ISSUER, subject: "bo", userId: bo.userId })).toBe(1);
  expect(await facts(id)).toEqual([{ ...as, action: "member.provisioned", data: { userId: bo.userId, role: "viewer" } }]);
  for (const wrong of [{ subject: " " }, { subject: "x".repeat(256) }, { displayName: "" }, { displayName: "x".repeat(201) }, { issuer: "" }, { role: "root" as never }])
    await expect(people.add(ada, org, { issuer: ISSUER, subject: "x", displayName: "X", role: "viewer", ...wrong })).rejects.toMatchObject(refusal("invalid", 400));

  // Changing a role is recorded with both roles; a change to the same role writes nothing; people elsewhere are unknown here.
  await people.changeRole(ada, org, id, "operator");
  expect(await member(id)).toEqual({ role: "operator", enabled: true });
  await people.changeRole(ada, org, id, "operator");
  await people.reactivate(ada, org, id);
  await people.add(ada, org, { issuer: ISSUER, subject: "bo", displayName: "Somebody else", role: "operator" });
  expect((await facts(id)).slice(1)).toEqual([{ ...as, action: "member.role_changed", data: { userId: bo.userId, previousRole: "viewer", role: "operator" } }]);
  await expect(people.changeRole(ada, org, randomUUID(), "viewer")).rejects.toMatchObject(refusal("unknown_person", 404));
  const foreign = await organization("foreign"), outsider = await person(foreign, "out", "operator");
  await expect(people.deactivate(ada, org, outsider.membershipId)).rejects.toMatchObject(refusal("unknown_person", 404));

  // Only administrators of this organization, as they are now, whatever an older actor still says.
  await expect(people.changeRole(ada, foreign, outsider.membershipId, "viewer")).rejects.toMatchObject({ status: 403 });
  const operator = { ...admin, membershipId: id, userId: bo.userId, role: "operator" as const };
  await expect(people.deactivate(web(operator), org, id)).rejects.toMatchObject({ status: 403 });
  await expect(people.deactivate(web({ ...operator, role: "admin" }), org, admin.membershipId)).rejects.toMatchObject({ status: 403 });

  // Deactivating ends their sessions at once and keeps the record; reactivating brings the person back, never an old session.
  const sessions = () => orm.em.fork().count(UserSessionEntity, { membershipId: id });
  const signIn = async (token: string) => new DatabaseIdentityRepository(orm.em.fork()).createSession(tokenHash(token), operator, new Date(Date.now() + 60_000));
  const token = opaqueToken();
  await signIn(token);
  await people.deactivate(ada, org, id);
  expect(await member(id)).toEqual({ role: "operator", enabled: false });
  expect(await sessions()).toBe(0);
  expect(await new DatabaseIdentityRepository(orm.em.fork()).resolveSession(tokenHash(token), new Date())).toBeUndefined();
  await orm.em.fork().insert(UserSessionEntity, { tokenHash: tokenHash(opaqueToken()), membershipId: id, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date() }); // Signed in at the same moment.
  await people.reactivate(ada, org, id);
  expect(await member(id)).toEqual({ role: "operator", enabled: true });
  expect(await sessions()).toBe(0);

  // An account that is disabled in the database stays out, here and when it is added again.
  await orm.em.fork().nativeUpdate(UserEntity, { id: bo.userId }, { enabled: false });
  await people.deactivate(ada, org, id);
  await expect(people.reactivate(ada, org, id)).rejects.toMatchObject(refusal("account_disabled"));
  await expect(people.add(ada, org, { issuer: ISSUER, subject: "bo", displayName: "Bo", role: "viewer" })).rejects.toMatchObject(refusal("account_disabled"));
  await orm.em.fork().nativeUpdate(UserEntity, { id: bo.userId }, { enabled: true });

  // Adding someone who was deactivated turns them back on with the new role, and both show in the trail.
  await people.add(ada, org, { issuer: ISSUER, subject: "bo", displayName: "Bo", role: "viewer" });
  expect(await member(id)).toEqual({ role: "viewer", enabled: true });
  expect((await facts(id)).slice(-2).map(({ action, data }) => [action, data])).toEqual(expect.arrayContaining([
    ["member.reactivated", { userId: bo.userId, role: "viewer" }], ["member.role_changed", { userId: bo.userId, previousRole: "operator", role: "viewer" }]]));

  // Nobody changes, deactivates or adds themselves again, not even while there is another administrator.
  await person(org, "second", "admin");
  await expect(people.changeRole(ada, org, admin.membershipId, "viewer")).rejects.toMatchObject(refusal("yourself"));
  await expect(people.deactivate(ada, org, admin.membershipId)).rejects.toMatchObject(refusal("yourself"));
  await expect(people.add(ada, org, { issuer: ISSUER, subject: "admin", displayName: "Ada", role: "viewer" })).rejects.toMatchObject(refusal("yourself"));
  expect(await member(admin.membershipId)).toEqual({ role: "admin", enabled: true });
  expect(await orm.migrator.checkSchema()).toBe(false);
}

async function lastAdministrator({ orm, people, organization, person, member, facts }: Setup) {
  const administrators = (organizationId: string) => orm.em.fork().count(MembershipEntity, { organizationId, role: "admin", enabled: true });

  // The first person of an organization may be anything: the rule only looks at a change that takes an administrator away.
  const org = await organization("first");
  const viewer = await people.add(system, org, { issuer: ISSUER, subject: "first-viewer", displayName: "Vi", role: "viewer" });
  expect(await facts(viewer)).toMatchObject([{ action: "member.provisioned", actorUserId: null, surface: null, data: { role: "viewer", reason: "provisioning" } }]);
  await people.deactivate(system, org, viewer);
  const only = await people.add(system, org, { issuer: ISSUER, subject: "first-admin", displayName: "Ada", role: "admin" });

  // Not even Taskbay itself, the command line or a directory takes the last one away.
  await expect(people.changeRole(system, org, only, "viewer")).rejects.toMatchObject(refusal("last_administrator"));
  await expect(people.deactivate(system, org, only)).rejects.toMatchObject(refusal("last_administrator"));
  await expect(people.add(system, org, { issuer: ISSUER, subject: "first-admin", displayName: "Ada", role: "operator" })).rejects.toMatchObject(refusal("last_administrator"));
  expect(await member(only)).toEqual({ role: "admin", enabled: true });
  expect((await facts(only)).map(({ action }) => action)).toEqual(["member.provisioned"]);

  // An administrator whose account is disabled cannot sign in, so they do not count, and may be removed.
  const locked = await person(org, "locked", "admin");
  await orm.em.fork().nativeUpdate(UserEntity, { id: locked.userId }, { enabled: false });
  await expect(people.deactivate(system, org, only)).rejects.toMatchObject(refusal("last_administrator"));
  await people.changeRole(system, org, locked.membershipId, "viewer");

  // Two administrators who demote each other: the first one wins, one after the other...
  const pair = await organization("pair");
  const one = await person(pair, "one", "admin"), two = await person(pair, "two", "admin");
  await people.changeRole(web(one), pair, two.membershipId, "viewer");
  await expect(people.changeRole(web(two), pair, one.membershipId, "viewer")).rejects.toMatchObject({ status: 403 });
  expect(await administrators(pair)).toBe(1);

  // ... and at the same moment. Only PostgreSQL really runs both at once.
  for (let round = 0; round < 10; round++) {
    const both = await organization(`both-${round}`);
    const left = await person(both, `left-${round}`, "admin"), right = await person(both, `right-${round}`, "admin");
    const outcomes = await Promise.allSettled([people.changeRole(web(left), both, right.membershipId, "viewer"), people.deactivate(web(right), both, left.membershipId)]);
    expect(outcomes.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await administrators(both)).toBe(1);
  }

  // Several runs of the command line at once, where the administrators change while the last changes still wait.
  for (let round = 0; round < 10; round++) {
    const many = await organization(`many-${round}`);
    const first = await person(many, `x-${round}`, "admin"), a = await person(many, `a-${round}`, "viewer"), b = await person(many, `b-${round}`, "viewer");
    const change = (who: Principal, role: OrganizationRole) => people.changeRole(system, many, who.membershipId, role);
    const outcomes = await Promise.allSettled([change(a, "admin"), change(b, "admin"), change(first, "viewer"), change(a, "viewer"), change(b, "viewer")]);
    for (const outcome of outcomes) if (outcome.status === "rejected") expect(outcome.reason).toMatchObject(refusal("last_administrator"));
    expect(await administrators(many)).toBeGreaterThan(0);
  }
}

async function temporary(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-people-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
async function using(config: DatabaseConfig, run: (setup: Setup) => Promise<void>) {
  const setup = await setUp(config);
  try { await run(setup); } finally { await setup.orm.close(true); }
}

function provision(directory: string, role: string) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "scripts/provision-identity.ts", "--issuer", `${ISSUER}/`, "--subject", "cli",
    "--organization", "cli", "--name", "Cleo", "--role", role, "--offline-pglite"],
  { encoding: "utf8", env: { ...process.env, A2A_DATABASE_PROFILE: "pglite", A2A_PGLITE_DATA_DIR: directory } });
  return { status, stdout, stderr };
}

describe("people management (PGlite)", () => {
  it("adds, changes, deactivates and reactivates people with guards and audit", async () => {
    await temporary((directory) => using({ profile: "pglite", dataDir: join(directory, "db") }, contract));
  }, 90_000);
  it("never loses the last administrator", async () => {
    await temporary((directory) => using({ profile: "pglite", dataDir: join(directory, "db") }, lastAdministrator));
  }, 90_000);
  it("holds the command line to the same rules", async () => {
    await temporary(async (directory) => {
      const dataDir = join(directory, "db"), config = { profile: "pglite", dataDir } as const;
      await using(config, async () => undefined);
      expect(provision(dataDir, "admin")).toMatchObject({ status: 0, stdout: "Identity membership provisioned.\n" });
      const refused = provision(dataDir, "viewer");
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain("This is the last administrator who can sign in.");
      const orm: MikroORM = await createDatabaseOrm(config);
      try {
        expect((await orm.em.fork().find(MembershipEntity, {})).map(({ role, enabled }) => ({ role, enabled }))).toEqual([{ role: "admin", enabled: true }]);
        expect(await orm.em.fork().find(SecurityAuditEntity, {})).toMatchObject([{ action: "member.provisioned", actorType: "system", dataJson: { reason: "provisioning" } }]);
      } finally { await orm.close(true); }
    });
  }, 90_000);
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
(postgresUrl ? describe : describe.skip)("people management (PostgreSQL)", () => {
  it("passes the same contract", async () => { await using({ profile: "postgresql", url: postgresUrl! }, contract); });
  it("never loses the last administrator", async () => { await using({ profile: "postgresql", url: postgresUrl! }, lastAdministrator); });
});
