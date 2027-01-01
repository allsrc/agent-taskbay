import type { EntityManager } from "@mikro-orm/core";
import { AgentEntity, TeamEntity, TeamMembershipEntity } from "../adapters/db/entities";
import { membersWithGrants } from "../adapters/db/member-access";
import type { OrganizationRole } from "../application/ports/identity";
import { AccessPolicy } from "../application/services/access-policy";

/**
 * The enabled members who hold a permission on an agent (or one skill of it) now, ordered by membership ID. `only` asks about these
 * memberships and no others. The people and their grants are loaded once and the ordinary access rule runs for each, so a large team costs
 * as many queries as a small one.
 */
export async function eligibleMembers(em: EntityManager, organizationId: string, target: { agentId: string; skillId: string | null }, permission: "read" | "operate",
  only?: readonly string[]): Promise<Array<{ membershipId: string; userId: string; displayName: string; role: OrganizationRole }>> {
  return (await membersWithGrants(em, organizationId, target.agentId, only))
    .filter(({ grants, ...member }) => new AccessPolicy({ ...member, organizationId }, grants).allows(target.agentId, permission, target.skillId))
    .map(({ membershipId, userId, displayName, role }) => ({ membershipId, userId, displayName, role }));
}

/**
 * The members of the team that hears of an agent's approvals first, for `AudienceInput.team`. Null when the agent has none, and when its team is
 * turned off: then everyone who may review is told at once. Whether a member may review is another question, and `audienceFor` asks it.
 */
export async function approvalTeam(em: EntityManager, organizationId: string, agentId: string): Promise<readonly string[] | null> {
  const fresh = { disableIdentityMap: true } as const;
  const agent = await em.findOne(AgentEntity, { id: agentId, organizationId }, fresh);
  const team = agent?.approvalTeamId ? await em.findOne(TeamEntity, { id: agent.approvalTeamId, organizationId, enabled: true }, fresh) : null;
  return team && (await em.find(TeamMembershipEntity, { teamId: team.id }, { ...fresh, orderBy: { membershipId: "asc" } })).map((member) => member.membershipId);
}
