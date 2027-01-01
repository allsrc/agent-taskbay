import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DatabaseAgentRegistry } from "./agent-registry";
import type { DatabaseConfig } from "../adapters/db/config";
import { bootstrapDefaultLocalOrganization } from "../adapters/db/default-organization";
import { AccessGrantEntity, MembershipEntity, TeamEntity, TeamMembershipEntity, UserEntity } from "../adapters/db/entities";
import { provisionIdentity } from "../adapters/db/identity-repository";
import { createDatabaseOrm } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { systemActor } from "../application/ports/actor";
import { SystemAccess } from "../application/services/access-policy";
import type { OrganizationRole } from "../application/ports/identity";
import { approvalTeam, eligibleMembers } from "./reviewers";
import { sharedPorts } from "./shared-ports";

async function contract(config: DatabaseConfig, directory: string) {
  const orm = await createDatabaseOrm(config);
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up();
    const org = await bootstrapDefaultLocalOrganization(createPersistenceRepositories(orm.em.fork()).organizations);
    const foreign = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "foreign", name: "Foreign", createdAt: new Date(), updatedAt: new Date() });
    const registry = new DatabaseAgentRegistry({ orm, environmentUrls: () => [], legacyFilePath: join(directory, "absent") }).as(systemActor("provisioning"));
    const [agent, open, other] = [await registry.add("https://a.example.test/card"), await registry.add("https://b.example.test/card"), await registry.add("https://c.example.test/card")];
    const names = new Map<string, string>();
    const person = async (name: string, role: OrganizationRole, organizationId = org.id) => {
      const made = await provisionIdentity(orm.em.fork(), { issuer: "https://idp.example.test", subject: name, displayName: name, organizationId, role });
      names.set(made.membershipId, name);
      return made;
    };
    const team = async (members: Array<{ membershipId: string }>, enabled = true) => {
      const em = orm.em.fork(); const id = randomUUID();
      em.create(TeamEntity, { id, organizationId: org.id, name: id, enabled }); await em.flush();
      for (const { membershipId } of members) em.create(TeamMembershipEntity, { id: randomUUID(), teamId: id, membershipId });
      await em.flush();
      return id;
    };
    const grant = async (subjectType: string, subjectId: string, permission: string, options: { agentId?: string; skillId?: string; enabled?: boolean } = {}) => {
      const em = orm.em.fork();
      em.create(AccessGrantEntity, { id: randomUUID(), organizationId: org.id, subjectType, subjectId, permission, agentId: options.agentId ?? agent.id, skillId: options.skillId ?? null, enabled: options.enabled ?? true });
      await em.flush();
    };

    await person("admin", "admin");
    await person("nothing", "operator");
    await person("elsewhere", "admin", foreign.id);
    const own = await person("own", "operator"), reader = await person("reader", "operator"), viewer = await person("viewer", "viewer");
    const teamed = await person("teamed", "operator"), lost = await person("lost", "operator"), skilled = await person("skilled", "operator");
    const off = await person("off", "operator"), gone = await person("gone", "admin"), revoked = await person("revoked", "operator");
    const stranger = await person("stranger", "operator"); const odd = await person("odd", "operator");
    await grant("membership", own.membershipId, "operate");
    await grant("membership", reader.membershipId, "read");
    await grant("membership", viewer.membershipId, "operate"); // A viewer never operates, whatever they were given.
    await grant("team", await team([teamed, reader]), "operate", { skillId: "deploy" });
    await grant("team", await team([teamed]), "operate");
    await grant("team", await team([lost], false), "operate"); // The team is disabled.
    await grant("membership", skilled.membershipId, "operate", { skillId: "deploy" });
    for (const each of [off, gone]) await grant("membership", each.membershipId, "operate");
    await orm.em.fork().nativeUpdate(MembershipEntity, { id: off.membershipId }, { enabled: false });
    await orm.em.fork().nativeUpdate(UserEntity, { id: gone.userId }, { enabled: false });
    await grant("membership", revoked.membershipId, "operate", { enabled: false });
    await grant("membership", stranger.membershipId, "operate", { agentId: other.id });
    await grant("membership", odd.membershipId, "own"); // Not a permission this release knows.
    await grant("organization", org.id, "read", { agentId: open.id });

    const ask = async (target: { agentId: string; skillId: string | null }, permission: "read" | "operate", only?: string[]) =>
      (await eligibleMembers(orm.em.fork(), org.id, target, permission, only)).map((member) => names.get(member.membershipId)).sort();
    const whole = { agentId: agent.id, skillId: null }, deploy = { agentId: agent.id, skillId: "deploy" };
    expect(await ask(whole, "operate")).toEqual(["admin", "own", "teamed"]);
    expect(await ask(deploy, "operate")).toEqual(["admin", "own", "reader", "skilled", "teamed"]);
    expect(await ask({ agentId: agent.id, skillId: "other" }, "operate")).toEqual(["admin", "own", "teamed"]);
    expect(await ask(whole, "read")).toEqual(["admin", "own", "reader", "teamed", "viewer"]);
    // A grant to the whole organization reaches every enabled member, and only to read.
    expect(await ask({ agentId: open.id, skillId: null }, "read")).toEqual(["admin", "lost", "nothing", "odd", "own", "reader", "revoked", "skilled", "stranger", "teamed", "viewer"]);
    expect(await ask({ agentId: open.id, skillId: null }, "operate")).toEqual(["admin"]);
    // `only` narrows; it never adds anyone.
    expect(await ask(whole, "operate", [own.membershipId, own.membershipId, reader.membershipId, off.membershipId, randomUUID()])).toEqual(["own"]);
    expect(await ask(whole, "operate", [])).toEqual([]);
    const listed = await eligibleMembers(orm.em.fork(), org.id, whole, "operate");
    expect(listed.map((member) => member.membershipId)).toEqual(listed.map((member) => member.membershipId).sort());
    expect(listed.find((member) => member.membershipId === own.membershipId)).toEqual({ membershipId: own.membershipId, userId: own.userId, displayName: "own", role: "operator" });
    // A change in the same unit of work counts at once.
    const em = orm.em.fork();
    expect((await eligibleMembers(em, org.id, whole, "operate")).map((member) => member.membershipId)).toContain(own.membershipId);
    await em.nativeUpdate(MembershipEntity, { id: own.membershipId }, { role: "viewer" });
    expect((await eligibleMembers(em, org.id, whole, "operate")).map((member) => member.membershipId)).not.toContain(own.membershipId);

    // The team that is told first. One that is turned off counts as none, and so does an agent of another organization.
    const first = await team([own, teamed]), idle = await team([own], false), choose = (approvalTeamId: string | null) => orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(org.id, agent.id, { approvalTeamId }, new Date()));
    const told = (organizationId = org.id) => approvalTeam(orm.em.fork(), organizationId, agent.id);
    expect(await told()).toBeNull();
    await choose(first);
    expect([await told(), await told(foreign.id)]).toEqual([[own.membershipId, teamed.membershipId].sort(), null]);
    await choose(idle); expect(await told()).toBeNull();
    await choose(await team([])); expect(await told()).toEqual([]);

    // The same answer as asking for each person alone, which is how every single check in the server is made.
    const everyone = await orm.em.fork().find(MembershipEntity, {});
    for (const agentId of [agent.id, open.id, other.id]) for (const skillId of [null, "deploy", "other"]) for (const permission of ["read", "operate"] as const) {
      const one = sharedPorts(orm.em.fork(), new SystemAccess(systemActor("notification-fanout")));
      const expected: string[] = [];
      for (const { id } of everyone) if (await one.membershipCan(org.id, id, agentId, skillId, permission)) expected.push(id);
      const all = (await eligibleMembers(orm.em.fork(), org.id, { agentId, skillId }, permission)).map((member) => member.membershipId);
      expect(all, `${agentId} ${skillId} ${permission}`).toEqual(expected.sort());
    }

    // Ten people cost as many queries as forty.
    const executed = vi.spyOn(orm.em.getConnection() as unknown as { executeQuery(...args: unknown[]): Promise<unknown> }, "executeQuery");
    const statements = async () => { executed.mockClear(); const found = await eligibleMembers(orm.em.fork(), org.id, whole, "operate"); return { found: found.length, queries: executed.mock.calls.length }; };
    const crowd: Array<{ membershipId: string }> = [];
    const grow = async (to: number) => { while (crowd.length < to) crowd.push(await person(`crowd-${crowd.length}`, "operator")); };
    await grow(10);
    const small = await team(crowd); await grant("team", small, "operate");
    const ten = await statements();
    await grow(40);
    await grant("team", await team(crowd.slice(10)), "operate");
    const forty = await statements();
    expect(forty.found - ten.found).toBe(30);
    expect(ten.queries).toBeGreaterThan(0);
    expect(ten.queries).toBeLessThanOrEqual(5);
    expect(forty.queries).toBe(ten.queries);
  } finally { await orm.close(true); }
}

async function temporary(config: (directory: string) => DatabaseConfig) {
  const directory = await mkdtemp(join(tmpdir(), "a2a-reviewers-"));
  try { await contract(config(directory), directory); } finally { await rm(directory, { recursive: true, force: true }); }
}
describe("who may review, on PGlite", () => {
  it("applies the access rule to the whole team in a handful of queries", () => temporary((directory) => ({ profile: "pglite", dataDir: join(directory, "db") })));
});
const postgresUrl = process.env.A2A_TEST_POSTGRES_URL;
if (process.env.CI === "true" && !postgresUrl) throw new Error("CI must set A2A_TEST_POSTGRES_URL");
if (postgresUrl && !decodeURIComponent(new URL(postgresUrl).pathname).includes("test")) throw new Error("A2A_TEST_POSTGRES_URL must target a test database");
(postgresUrl ? describe : describe.skip)("who may review, on PostgreSQL", () => {
  it("applies the access rule to the whole team in a handful of queries", () => temporary(() => ({ profile: "postgresql", url: postgresUrl! })));
});
