import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MikroORM } from "@mikro-orm/core";
import { AccessGrantEntity, AgentCredentialEntity, SecurityAuditEntity, TeamEntity, TeamMembershipEntity } from "../adapters/db/entities";
import { provisionIdentity } from "../adapters/db/identity-repository";
import { createDatabaseOrm } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { DatabaseAgentRegistry } from "../adapters/db/agent-registry";
import { personActor, systemActor, type PersonActor } from "../application/ports/actor";
import type { OrganizationRole } from "../application/ports/identity";
import { grantService, peopleService, readAccessAdministration, teamService } from "./access-administration";

let directory: string, orm: MikroORM, org: string, agentId: string;
let admin: PersonActor, operator: PersonActor;

const services = () => ({ teams: teamService({ orm }), grants: grantService({ orm }), people: peopleService({ orm }) });
const refusal = (code: string, status = 409) => ({ name: "AccessAdminError", code, status });
const facts = async (targetId: string) => (await orm.em.fork().find(SecurityAuditEntity, { targetId }, { orderBy: { createdAt: "asc" } }))
  .map(({ action, agentId, surface, dataJson }) => ({ action, agentId, surface, data: dataJson }));

async function person(role: OrganizationRole, organizationId = org) {
  const subject = randomUUID();
  return personActor(await provisionIdentity(orm.em.fork(), { issuer: "https://idp.test", subject, organizationId, displayName: `${role} ${subject.slice(0, 4)}`, role }), "web");
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "a2a-access-admin-"));
  orm = await createDatabaseOrm({ profile: "pglite", dataDir: join(directory, "db") });
  await orm.migrator.up();
  const registry = new DatabaseAgentRegistry({ orm, legacyFilePath: join(directory, "absent"), environmentUrls: () => [] }).as(systemActor("provisioning"));
  agentId = (await registry.add("https://agent.test/card")).id;
  org = (await createPersistenceRepositories(orm.em.fork()).organizations.findBySlug("local"))!.id;
  admin = await person("admin"); operator = await person("operator");
}, 60_000);
afterAll(async () => { await orm.close(true); await rm(directory, { recursive: true, force: true }); });

describe("teams", () => {
  it("allows one enabled team per name, whatever its case", async () => {
    const { teams } = services();
    const first = await teams.create(admin, org, "  Release Managers ");
    expect((await orm.em.fork().findOneOrFail(TeamEntity, { id: first })).name).toBe("Release Managers");
    await expect(teams.create(admin, org, "release managers")).rejects.toMatchObject(refusal("team_name_taken"));
    for (const name of [" ", "x".repeat(201)]) await expect(teams.create(admin, org, name)).rejects.toMatchObject(refusal("invalid", 400));

    // A disabled team gives its name up, and cannot come back while another team has it.
    await teams.setEnabled(admin, org, first, false);
    const second = await teams.create(admin, org, "RELEASE MANAGERS");
    await expect(teams.setEnabled(admin, org, first, true)).rejects.toMatchObject(refusal("team_name_taken"));
    await teams.setEnabled(admin, org, second, false);
    await teams.setEnabled(admin, org, first, true);
    await teams.setEnabled(admin, org, first, true);
    expect(await facts(first)).toEqual(["team.created", "team.disabled", "team.enabled"].map((action) => ({ action, agentId: null, surface: "web", data: { teamName: "Release Managers" } })));
  });

  it("renames a team, also to other capitals of its own name, but not to the name of another", async () => {
    const { teams } = services();
    const team = await teams.create(admin, org, "Legal"); await teams.create(admin, org, "Audit");
    await teams.rename(admin, org, team, "LEGAL");
    await teams.rename(admin, org, team, "LEGAL");
    await expect(teams.rename(admin, org, team, "audit")).rejects.toMatchObject(refusal("team_name_taken"));
    expect((await facts(team)).slice(1)).toEqual([{ action: "team.renamed", agentId: null, surface: "web", data: { previousName: "Legal", teamName: "LEGAL" } }]);
  });

  it("adds and removes people once, and records whom", async () => {
    const { teams, people } = services();
    const team = await teams.create(admin, org, "Payments"), member = await person("viewer");
    await teams.addMember(admin, org, team, member.membershipId);
    await teams.addMember(admin, org, team, member.membershipId);
    expect(await orm.em.fork().count(TeamMembershipEntity, { teamId: team })).toBe(1);
    await teams.removeMember(admin, org, team, member.membershipId);
    await teams.removeMember(admin, org, team, member.membershipId);
    const data = { teamName: "Payments", membershipId: member.membershipId, userId: member.userId };
    expect((await facts(team)).slice(1).map(({ action, data }) => ({ action, data }))).toEqual([{ action: "team.member_added", data }, { action: "team.member_removed", data }]);

    // Taking access away always works; giving it needs an enabled team and an active person.
    await teams.addMember(admin, org, team, member.membershipId);
    await people.deactivate(admin, org, member.membershipId);
    await teams.removeMember(admin, org, team, member.membershipId);
    await expect(teams.addMember(admin, org, team, member.membershipId)).rejects.toMatchObject(refusal("person_deactivated"));
    await teams.setEnabled(admin, org, team, false);
    await expect(teams.addMember(admin, org, team, operator.membershipId)).rejects.toMatchObject(refusal("team_disabled"));
    await expect(teams.addMember(admin, org, randomUUID(), operator.membershipId)).rejects.toMatchObject(refusal("unknown_team", 404));
    await expect(teams.removeMember(admin, org, team, randomUUID())).rejects.toMatchObject(refusal("unknown_person", 404));
  });
});

describe("grants", () => {
  it("gives the same access once and records recipient, agent, skill and permission", async () => {
    const { teams, grants } = services();
    const team = await teams.create(admin, org, "Refunds"), wanted = { subjectType: "team", subjectId: team, agentId, skillId: null, permission: "operate" } as const;
    const id = await grants.grant(admin, org, wanted);
    expect(await grants.grant(admin, org, wanted)).toBe(id);
    expect(await orm.em.fork().count(AccessGrantEntity, { subjectId: team })).toBe(1);
    await grants.revoke(admin, org, id);
    await grants.revoke(admin, org, id);
    const data = { subjectType: "team", subjectId: team, skillId: null, permission: "operate", teamName: "Refunds" };
    expect(await facts(id)).toEqual(["access.granted", "access.revoked"].map((action) => ({ action, agentId, surface: "web", data })));
    expect(await grants.grant(admin, org, wanted)).not.toBe(id);
  });

  it("refuses what is not there", async () => {
    const { teams, grants } = services();
    const base = { subjectType: "membership", subjectId: operator.membershipId, agentId, skillId: null, permission: "read" } as const;
    await expect(grants.grant(admin, org, { ...base, agentId: randomUUID() })).rejects.toMatchObject(refusal("unknown_agent", 404));
    await expect(grants.grant(admin, org, { ...base, subjectId: randomUUID() })).rejects.toMatchObject(refusal("unknown_subject", 404));
    await expect(grants.grant(admin, org, { ...base, subjectType: "organization", subjectId: randomUUID() })).rejects.toMatchObject(refusal("unknown_subject", 404));
    const disabled = await teams.create(admin, org, "Gone"); await teams.setEnabled(admin, org, disabled, false);
    await expect(grants.grant(admin, org, { ...base, subjectType: "team", subjectId: disabled })).rejects.toMatchObject(refusal("unknown_subject", 404));
    await expect(grants.grant(admin, org, { ...base, permission: "own" as never })).rejects.toMatchObject(refusal("invalid", 400));
    await expect(grants.revoke(admin, org, randomUUID())).rejects.toMatchObject(refusal("unknown_grant", 404));
    await createPersistenceRepositories(orm.em.fork()).agents.appendCardSnapshot({ id: randomUUID(), agentId, fetchedAt: new Date(), resolvedCardUrl: null, rawCardJson: {},
      normalizedCardJson: { name: "Agent", skills: [{ id: "refunds", name: "Refunds" }] }, complianceJson: {}, signatureStatus: "unsigned", digest: "0".repeat(64) });
    await expect(grants.grant(admin, org, { ...base, skillId: "private" })).rejects.toMatchObject(refusal("unknown_skill", 400));
    await grants.grant(admin, org, { ...base, skillId: "refunds" });
  });
});

describe("who may administer", () => {
  it("refuses everyone but an administrator of the organization, for changes and for reading", async () => {
    const { teams, grants, people } = services();
    const foreign = await createPersistenceRepositories(orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "foreign", name: "Foreign", createdAt: new Date(), updatedAt: new Date() });
    const outsider = await person("admin", foreign.id), demoted = await person("admin"), gone = await person("admin");
    await people.changeRole(admin, org, demoted.membershipId, "viewer");
    await people.deactivate(admin, org, gone.membershipId);
    const before = await orm.em.fork().count(SecurityAuditEntity);
    for (const [actor, status] of [[operator, 403], [outsider, 403], [demoted, 403], [gone, 401]] as const) {
      await expect(teams.create(actor, org, "Mine")).rejects.toMatchObject({ status });
      await expect(grants.grant(actor, org, { subjectType: "membership", subjectId: actor.membershipId, agentId, skillId: null, permission: "operate" })).rejects.toMatchObject({ status });
      await expect(people.add(actor, org, { issuer: "https://idp.test", subject: "friend", displayName: "Friend", role: "admin" })).rejects.toMatchObject({ status });
    }
    for (const [actor, status] of [[operator, 403], [demoted, 403], [gone, 401]] as const) await expect(readAccessAdministration(actor, { orm })).rejects.toMatchObject({ status });
    expect(await orm.em.fork().count(SecurityAuditEntity)).toBe(before);
    expect((await readAccessAdministration(outsider, { orm })).memberships).toHaveLength(1);
  });

  it("reads people, teams, grants and credential facts, and never a secret", async () => {
    await orm.em.fork().insert(AgentCredentialEntity, { id: randomUUID(), organizationId: org, agentId, kind: "bearer", ciphertext: "sealed-text", keyId: "key-name", enabled: true, updatedAt: new Date() });
    const view = await readAccessAdministration(admin, { orm });
    expect(Object.keys(view).sort()).toEqual(["credentials", "grants", "identity", "inactiveMemberships", "memberships", "organizationId", "teamMembers", "teams"]);
    expect(view.identity).toEqual({ mode: "development", issuer: null, selfMembershipId: admin.membershipId });
    expect(view.teams).toContainEqual(expect.objectContaining({ name: "Gone", enabled: false }));
    expect(view.credentials).toEqual([{ agentId, kind: "bearer", enabled: true, updatedAt: expect.any(Date) }]);
    expect(JSON.stringify(view)).not.toMatch(/sealed-text|key-name|idp\.test/);
  });
});
