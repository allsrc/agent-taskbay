import type { EntityManager } from "@mikro-orm/core";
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
