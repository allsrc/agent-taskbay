import type { EntityManager } from "@mikro-orm/core";
import type { OrganizationRole } from "../../application/ports/identity";
import type { AccessGrant } from "../../application/ports/security";
import { AccessGrantEntity, MembershipEntity, TeamEntity, TeamMembershipEntity, UserEntity } from "./entities";

export interface MemberGrants { membershipId: string; userId: string; displayName: string; role: OrganizationRole; grants: AccessGrant[] }

const ROLES: readonly string[] = ["admin", "operator", "viewer"] satisfies OrganizationRole[];
const PERMISSIONS: readonly string[] = ["read", "operate"] satisfies AccessGrant["permission"][];

/**
 * The enabled members of an organization, each with the grants on one agent, or on each of several, that apply to them, in five queries however many there are.
 * It decides nothing: `AccessPolicy` does. `only` limits the answer to these memberships. Always read fresh, ordered by membership ID.
 */
export async function membersWithGrants(em: EntityManager, organizationId: string, agentId: string | readonly string[], only?: readonly string[]): Promise<MemberGrants[]> {
  if (only && !only.length) return [];
  const fresh = { disableIdentityMap: true } as const;
  const members = await em.find(MembershipEntity, { organizationId, enabled: true, role: { $in: [...ROLES] }, ...(only ? { id: { $in: [...new Set(only)] } } : {}) },
    { ...fresh, orderBy: { id: "asc" } });
  if (!members.length) return [];
  const users = new Map((await em.find(UserEntity, { id: { $in: members.map((member) => member.userId) }, enabled: true }, fresh)).map((user) => [user.id, user.displayName]));
  const bySubject = new Map<string, AccessGrant[]>();
  for (const grant of await em.find(AccessGrantEntity, { organizationId, agentId: typeof agentId === "string" ? agentId : { $in: [...agentId] }, enabled: true, permission: { $in: [...PERMISSIONS] } }, fresh)) {
    const key = `${grant.subjectType}:${grant.subjectId}`;
    bySubject.set(key, [...bySubject.get(key) ?? [], { id: grant.id, organizationId: grant.organizationId, agentId: grant.agentId, enabled: grant.enabled, subjectId: grant.subjectId,
      skillId: grant.skillId ?? null, subjectType: grant.subjectType as AccessGrant["subjectType"], permission: grant.permission as AccessGrant["permission"] }]);
  }
  const granted = [...bySubject.keys()].flatMap((key) => key.startsWith("team:") ? [key.slice("team:".length)] : []);
  const teams = granted.length ? await em.find(TeamEntity, { id: { $in: granted }, organizationId, enabled: true }, fresh) : [];
  const teamsOf = new Map<string, string[]>();
  for (const link of teams.length ? await em.find(TeamMembershipEntity, { teamId: { $in: teams.map((team) => team.id) } }, fresh) : [])
    teamsOf.set(link.membershipId, [...teamsOf.get(link.membershipId) ?? [], link.teamId]);
  return members.flatMap((member) => {
    const displayName = users.get(member.userId);
    if (displayName === undefined) return [];
    const subjects = [`organization:${organizationId}`, `membership:${member.id}`, ...(teamsOf.get(member.id) ?? []).map((team) => `team:${team}`)];
    return [{ membershipId: member.id, userId: member.userId, displayName, role: member.role as OrganizationRole, grants: subjects.flatMap((subject) => bySubject.get(subject) ?? []) }];
  });
}
