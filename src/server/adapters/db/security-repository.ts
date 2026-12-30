import type { EntityManager, FilterQuery } from "@mikro-orm/core";
import type { Access } from "../../application/ports/access";
import type { Principal } from "../../application/ports/identity";
import type { AccessGrant, AccessPolicyRepository } from "../../application/ports/security";
import { AccessPolicy } from "../../application/services/access-policy";
import { currentPrincipal } from "../auth/principal-context";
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

export async function requestAccessPolicy(em: EntityManager): Promise<AccessPolicy | undefined> {
  const principal = currentPrincipal();
  return principal ? new AccessPolicy(principal, await new DatabaseAccessPolicyRepository(em).grantsFor(principal)) : undefined;
}

/** The tasks an actor may read. A person is always kept to their organization; Taskbay itself is not. */
export function taskFilter({ actor, scope }: Access): FilterQuery<TaskEntity> {
  const organization = actor.kind === "person" ? { organizationId: actor.organizationId } : {};
  if (scope === "all") return organization;
  if (!scope.length) return { ...organization, id: { $in: [] } };
  return { ...organization, $or: scope.map(({ agentId, skillId }) => ({ agentId, ...(skillId !== null ? { skillId } : {}) })) };
}

/** Indexed typed task predicates apply before pagination/content loading. Workers have no human context. */
export async function taskAccessFilter(em: EntityManager): Promise<FilterQuery<TaskEntity>> {
  const policy = await requestAccessPolicy(em);
  if (!policy || policy.principal.role === "admin") return {};
  const conditions = policy.grants.map((grant) => ({ agentId: grant.agentId,
    ...(grant.skillId !== null ? { skillId: grant.skillId } : {}) }));
  return conditions.length ? { $or: conditions } : { id: { $in: [] } };
}
