import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { OrganizationRole } from "../../application/ports/identity";
import type { Member, PeopleRepository, Team, TeamRepository } from "../../application/ports/people";
import { ExternalIdentityEntity, MembershipEntity, TeamEntity, TeamMembershipEntity, UserEntity, UserSessionEntity } from "./entities";
import { lockIdentity } from "./identity-repository";

/**
 * Locks an organization's people, teams and grants until the transaction ends, then reads the memberships that can administer it.
 * The lock is on the organization itself: administrators come and go, so a lock on their rows could end up holding nothing.
 */
export async function lockOrganization(em: EntityManager, organizationId: string): Promise<string[]> {
  const run = async (sql: string): Promise<Array<{ id: string }>> => em.getConnection().execute(sql, [organizationId], "all", em.getTransactionContext());
  // "no key update" does not hold up new rows that only refer to the organization, such as tasks.
  await run(`select "id" from "organizations" where "id" = ? for no key update`);
  // A statement of its own, so it sees what the transaction that held the lock before has committed.
  return (await run(`select m."id" from "memberships" m join "users" u on u."id" = m."user_id"
    where m."organization_id" = ? and m."role" = 'admin' and m."enabled" and u."enabled" order by m."id"`)).map((row) => row.id);
}

export class DatabasePeopleRepository implements PeopleRepository {
  constructor(private readonly em: EntityManager) {}

  async findByIdentity(issuer: string, subject: string) {
    await lockIdentity(this.em, { issuer, subject });
    const identity = await this.em.findOne(ExternalIdentityEntity, { issuer, subject });
    return identity ? { userId: identity.userId, accountEnabled: await this.accountEnabled(identity.userId) } : undefined;
  }
  async addPerson({ issuer, subject, displayName }: { issuer: string; subject: string; displayName: string }) {
    const user = this.em.create(UserEntity, { id: randomUUID(), displayName, enabled: true, createdAt: new Date() });
    await this.em.flush();
    this.em.create(ExternalIdentityEntity, { id: randomUUID(), userId: user.id, issuer, subject });
    await this.em.flush();
    return user.id;
  }
  async find(organizationId: string, membershipId: string) { return this.member(await this.em.findOne(MembershipEntity, { id: membershipId, organizationId })); }
  async findByUser(organizationId: string, userId: string) { return this.member(await this.em.findOne(MembershipEntity, { organizationId, userId })); }
  async addMember(organizationId: string, { userId, role }: { userId: string; role: OrganizationRole }) {
    const member = this.em.create(MembershipEntity, { id: randomUUID(), organizationId, userId, role, enabled: true });
    await this.em.flush();
    return member.id;
  }
  async save({ id, role, enabled }: Member) {
    const member = await this.em.findOneOrFail(MembershipEntity, { id });
    if (member.enabled !== enabled) await this.em.nativeDelete(UserSessionEntity, { membershipId: id });
    this.em.assign(member, { role, enabled });
    await this.em.flush();
  }

  private async accountEnabled(userId: string) { return (await this.em.findOneOrFail(UserEntity, { id: userId })).enabled; }
  private async member(row: MembershipEntity | null): Promise<Member | undefined> {
    return row ? { id: row.id, userId: row.userId, role: row.role as OrganizationRole, enabled: row.enabled, accountEnabled: await this.accountEnabled(row.userId) } : undefined;
  }
}

const teamRecord = ({ id, name, enabled }: Team): Team => ({ id, name, enabled });

export class DatabaseTeamRepository implements TeamRepository {
  constructor(private readonly em: EntityManager) {}

  async find(organizationId: string, teamId: string) {
    const team = await this.em.findOne(TeamEntity, { id: teamId, organizationId });
    return team ? teamRecord(team) : undefined;
  }
  async enabled(organizationId: string) { return (await this.em.find(TeamEntity, { organizationId, enabled: true })).map(teamRecord); }
  async add(organizationId: string, name: string) {
    const team = this.em.create(TeamEntity, { id: randomUUID(), organizationId, name, enabled: true });
    await this.em.flush();
    return teamRecord(team);
  }
  async save({ id, name, enabled }: Team) {
    this.em.assign(await this.em.findOneOrFail(TeamEntity, { id }), { name, enabled });
    await this.em.flush();
  }
  async addMember(teamId: string, membershipId: string) {
    if (await this.em.findOne(TeamMembershipEntity, { teamId, membershipId })) return false;
    this.em.create(TeamMembershipEntity, { id: randomUUID(), teamId, membershipId });
    await this.em.flush();
    return true;
  }
  async removeMember(teamId: string, membershipId: string) { return await this.em.nativeDelete(TeamMembershipEntity, { teamId, membershipId }) > 0; }
}
