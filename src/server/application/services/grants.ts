import type { Actor } from "../ports/actor";
import { AccessAdminError, type AccessAdministrationPorts, type AccessAdministrationUnitOfWork, type NewGrant } from "../ports/people";
import type { AccessGrant } from "../ports/security";
import { administer } from "./people";

const MISSING = {
  agent: ["Unknown agent.", 404, "unknown_agent"], subject: ["Unknown grant subject.", 404, "unknown_subject"],
  skill: ["Only skills on the public Agent Card can be granted.", 400, "unknown_skill"],
} as const;

/** What people and teams may do with an agent or one of its skills. */
export class GrantService {
  constructor(private readonly work: AccessAdministrationUnitOfWork) {}

  /** Giving the same access twice changes nothing and answers with the grant that is already there. */
  async grant(actor: Actor, organizationId: string, input: NewGrant): Promise<string> {
    const { subjectType, subjectId, agentId, skillId, permission } = input;
    if (!["read", "operate"].includes(permission) || !["organization", "membership", "team"].includes(subjectType) || (skillId !== null && (!skillId || skillId.length > 255)))
      throw new AccessAdminError("Invalid grant.", 400, "invalid");
    const wanted: NewGrant = { subjectType, subjectId, agentId, skillId, permission };
    return administer(this.work, actor, organizationId, async (ports) => {
      const missing = await ports.grants.missing(organizationId, wanted);
      if (missing) { const [message, status, code] = MISSING[missing]; throw new AccessAdminError(message, status, code); }
      const same = await ports.grants.findSame(organizationId, wanted);
      if (same) return same.id;
      const grant = await ports.grants.add(organizationId, wanted);
      await this.record(ports, organizationId, "access.granted", grant);
      return grant.id;
    });
  }

  /** Keeps the row, so the trail can still say what was revoked. */
  async revoke(actor: Actor, organizationId: string, grantId: string): Promise<void> {
    await administer(this.work, actor, organizationId, async (ports) => {
      const grant = await ports.grants.find(organizationId, grantId);
      if (!grant) throw new AccessAdminError("Unknown grant.", 404, "unknown_grant");
      if (!grant.enabled) return;
      await ports.grants.disable(grant.id);
      await this.record(ports, organizationId, "access.revoked", grant);
    });
  }

  private async record(ports: AccessAdministrationPorts, organizationId: string, action: "access.granted" | "access.revoked", grant: AccessGrant) {
    const { subjectType, subjectId, skillId, permission } = grant;
    const team = subjectType === "team" ? await ports.teams.find(organizationId, subjectId) : undefined;
    await ports.audit.append(organizationId, ports.actor, { action, targetId: grant.id, agentId: grant.agentId,
      data: { subjectType, subjectId, skillId, permission, ...(team ? { teamName: team.name } : {}) } });
  }
}
