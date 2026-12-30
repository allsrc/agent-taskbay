import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { Principal } from "../../application/ports/identity";
import type { AccessGrant } from "../../application/ports/security";
import { viewAgentCard } from "../../../shared/agent-card";
import { AccessGrantEntity, AgentEntity, MembershipEntity, TeamEntity } from "./entities";
import { DatabaseIdentityRepository } from "./identity-repository";
import { createPersistenceRepositories } from "./repositories";

export async function createGrant(em: EntityManager, principal: Principal, input: Omit<AccessGrant, "id" | "organizationId" | "enabled">) {
  if (principal.role !== "admin") throw new Error("Administrator required.");
  if (!["read", "operate"].includes(input.permission) || !["organization", "membership", "team"].includes(input.subjectType) ||
    (input.skillId !== null && (!input.skillId || input.skillId.length > 255))) throw new Error("Invalid grant.");
  if (!await em.findOne(AgentEntity, {id: input.agentId, organizationId: principal.organizationId, enabled: true})) throw new Error("Unknown agent.");
  if (input.skillId !== null) {
    const agents = createPersistenceRepositories(em).agents;
    const snapshot = await agents.findLatestCardSnapshot(input.agentId);
    if (!viewAgentCard(snapshot?.normalizedCardJson).skills.some((skill) => skill.id === input.skillId) &&
      (snapshot || await agents.findLatestExtendedCardSnapshot(principal.organizationId, input.agentId)))
      throw new Error("Only skills on the public Agent Card can be granted.");
  }
  const valid = input.subjectType === "organization" ? input.subjectId === principal.organizationId :
    input.subjectType === "membership" ? Boolean(await em.findOne(MembershipEntity, { id: input.subjectId, organizationId: principal.organizationId, enabled: true })) :
      Boolean(await em.findOne(TeamEntity, { id: input.subjectId, organizationId: principal.organizationId, enabled: true }));
  if (!valid) throw new Error("Unknown grant subject.");
  const grant = em.create(AccessGrantEntity, { ...input, id: randomUUID(), organizationId: principal.organizationId, enabled: true });
  await em.flush();
  await new DatabaseIdentityRepository(em).appendAudit(principal, "access.granted", grant.id);
  return grant;
}
