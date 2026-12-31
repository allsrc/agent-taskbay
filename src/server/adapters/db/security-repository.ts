import type { EntityManager, FilterQuery } from "@mikro-orm/core";
import type { Access } from "../../application/ports/access";
import type { Principal } from "../../application/ports/identity";
import type { AccessGrant, AccessPolicyRepository } from "../../application/ports/security";
import { AccessGrantEntity, TaskEntity, TeamEntity, TeamMembershipEntity } from "./entities";

export class DatabaseAccessPolicyRepository implements AccessPolicyRepository {
  constructor(private readonly em: EntityManager) {}
  async grantsFor(principal: Principal): Promise<AccessGrant[]> {
    const links = await this.em.find(TeamMembershipEntity, { membershipId: principal.membershipId });
    const teams = links.length ? await this.em.find(TeamEntity, { id: { $in: links.map((link) => link.teamId) },
      organizationId: principal.organizationId, enabled: true }) : [];
    const grants = await this.em.find(AccessGrantEntity, { organizationId: principal.organizationId, enabled: true,
      $or: [{ subjectType: "organization", subjectId: principal.organizationId },
        { subjectType: "membership", subjectId: principal.membershipId },
        { subjectType: "team", subjectId: { $in: teams.map((team) => team.id) } }] });
    return grants.filter((grant) => ["read", "operate"].includes(grant.permission)).map((grant) => ({ ...grant,
      skillId: grant.skillId ?? null, subjectType: grant.subjectType as AccessGrant["subjectType"], permission: grant.permission as AccessGrant["permission"] }));
  }
}

/** The tasks an actor may read. A person is always kept to their organization; Taskbay itself is not. */
export function taskFilter({ actor, scope }: Access): FilterQuery<TaskEntity> {
  const organization = actor.kind === "person" ? { organizationId: actor.organizationId } : {};
  if (scope === "all") return organization;
  if (!scope.length) return { ...organization, id: { $in: [] } };
  return { ...organization, $or: scope.map(({ agentId, skillId }) => ({ agentId, ...(skillId !== null ? { skillId } : {}) })) };
}
