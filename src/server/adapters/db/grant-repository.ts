import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { PersonActor } from "../../application/ports/actor";
import type { GrantRepository, NewGrant } from "../../application/ports/people";
import type { AccessGrant } from "../../application/ports/security";
import { viewAgentCard } from "../../../shared/agent-card";
import { DatabaseAuditLog } from "./audit-log";
import { AccessGrantEntity, AgentEntity, MembershipEntity, TeamEntity } from "./entities";
import { createPersistenceRepositories } from "./repositories";

function grantRecord(row: AccessGrantEntity): AccessGrant {
  return { id: row.id, organizationId: row.organizationId, subjectType: row.subjectType as AccessGrant["subjectType"], subjectId: row.subjectId,
    agentId: row.agentId, skillId: row.skillId ?? null, permission: row.permission as AccessGrant["permission"], enabled: row.enabled };
}

export class DatabaseGrantRepository implements GrantRepository {
  constructor(private readonly em: EntityManager) {}

  async missing(organizationId: string, { agentId, skillId, subjectType, subjectId }: NewGrant) {
    if (!await this.em.findOne(AgentEntity, { id: agentId, organizationId, enabled: true })) return "agent";
    if (skillId !== null && !await this.hasPublicSkill(organizationId, agentId, skillId)) return "skill";
    const target = { id: subjectId, organizationId, enabled: true };
    const known = subjectType === "organization" ? subjectId === organizationId
      : subjectType === "team" ? await this.em.findOne(TeamEntity, target) : await this.em.findOne(MembershipEntity, target);
    return known ? undefined : "subject";
  }
  async find(organizationId: string, grantId: string) {
    const row = await this.em.findOne(AccessGrantEntity, { id: grantId, organizationId });
    return row ? grantRecord(row) : undefined;
  }
  async findSame(organizationId: string, grant: NewGrant) {
    const row = await this.em.findOne(AccessGrantEntity, { ...grant, organizationId, enabled: true });
    return row ? grantRecord(row) : undefined;
  }
  async add(organizationId: string, { subjectType, subjectId, agentId, skillId, permission }: NewGrant) {
    const row = this.em.create(AccessGrantEntity, { id: randomUUID(), organizationId, subjectType, subjectId, agentId, skillId, permission, enabled: true });
    await this.em.flush();
    return grantRecord(row);
  }
  async disable(grantId: string) {
    this.em.assign(await this.em.findOneOrFail(AccessGrantEntity, { id: grantId }), { enabled: false });
    await this.em.flush();
  }

  /** Before the first card was read any skill ID is accepted; sending checks it again. */
  private async hasPublicSkill(organizationId: string, agentId: string, skillId: string) {
    const agents = createPersistenceRepositories(this.em).agents;
    const snapshot = await agents.findLatestCardSnapshot(agentId);
    return viewAgentCard(snapshot?.normalizedCardJson).skills.some((skill) => skill.id === skillId) ||
      (!snapshot && !await agents.findLatestExtendedCardSnapshot(organizationId, agentId));
  }
}

/** For tests and the `verify-*` scripts, which set up access without the console. Everything else uses `GrantService`. */
export async function createGrant(em: EntityManager, admin: PersonActor, input: NewGrant) {
  if (admin.role !== "admin") throw new Error("Administrator required.");
  const grants = new DatabaseGrantRepository(em);
  const missing = await grants.missing(admin.organizationId, input);
  if (missing) throw new Error({ agent: "Unknown agent.", subject: "Unknown grant subject.", skill: "Only skills on the public Agent Card can be granted." }[missing]);
  const grant = await grants.add(admin.organizationId, input);
  await new DatabaseAuditLog(em).append(admin.organizationId, admin, { action: "access.granted", targetId: grant.id, agentId: grant.agentId });
  return grant;
}
