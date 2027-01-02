import type { MikroORM } from "@mikro-orm/core";
import { loadAuthConfig } from "../adapters/auth/config";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { DatabaseChannelRepository } from "../adapters/db/channel-repository";
import { AccessGrantEntity, AgentCredentialEntity, ChannelAccountEntity, ChannelEntity, MembershipEntity, TeamEntity, TeamMembershipEntity, UserEntity } from "../adapters/db/entities";
import { DatabaseGrantRepository } from "../adapters/db/grant-repository";
import { withJobEntityManager } from "../adapters/db/orm";
import { DatabasePeopleRepository, DatabaseTeamRepository, lockOrganization } from "../adapters/db/people-repository";
import type { PersonActor } from "../application/ports/actor";
import { AccessAdminError, type AccessAdministrationUnitOfWork } from "../application/ports/people";
import { GrantService } from "../application/services/grants";
import { PeopleService, requireAdministrator } from "../application/services/people";
import { TeamService } from "../application/services/teams";
import { accessFor } from "./access";

export { AccessAdminError } from "../application/ports/people";

type Options = { orm?: MikroORM };

function unitOfWork({ orm }: Options): AccessAdministrationUnitOfWork {
  return { run: (actor, organizationId, work) => withJobEntityManager((em) => em.transactional(async (tx) => {
    const administrators = await lockOrganization(tx, organizationId);
    // Read after the lock, so an administrator who was demoted a moment ago no longer counts as one.
    const { actor: current } = await accessFor(tx, actor);
    return work({ actor: current, administrators, people: new DatabasePeopleRepository(tx), teams: new DatabaseTeamRepository(tx),
      grants: new DatabaseGrantRepository(tx), audit: new DatabaseAuditLog(tx), channels: new DatabaseChannelRepository(tx) });
  }), orm) };
}

export const peopleService = (options: Options = {}) => new PeopleService(unitOfWork(options));
export const teamService = (options: Options = {}) => new TeamService(unitOfWork(options));
export const grantService = (options: Options = {}) => new GrantService(unitOfWork(options));

/** The address of the provider that people sign in with. The browser never supplies it. */
export function signInIssuer(): string {
  const auth = loadAuthConfig();
  if (auth.mode !== "oidc") throw new AccessAdminError("Adding people needs OIDC sign-in. This console is running in local development mode.", 409, "needs_oidc");
  return auth.issuer;
}

/** Everything the Admin screens show about people, teams and access. Credentials appear as facts, never as values. */
export async function readAccessAdministration(actor: PersonActor, { orm }: Options = {}) {
  return withJobEntityManager(async (em) => {
    const { actor: current } = await accessFor(em, actor);
    const { organizationId } = current;
    requireAdministrator(current, organizationId);
    const teams = await em.find(TeamEntity, { organizationId });
    const everyone = await em.find(MembershipEntity, { organizationId });
    const users = everyone.length ? await em.find(UserEntity, { id: { $in: everyone.map((member) => member.userId) }, enabled: true }) : [];
    const names = new Map(users.map((user) => [user.id, user.displayName]));
    const people = (enabled: boolean) => everyone.filter((member) => member.enabled === enabled && names.has(member.userId))
      .map((member) => ({ id: member.id, role: member.role, name: names.get(member.userId)! }));
    const auth = loadAuthConfig();
    const grants = await em.find(AccessGrantEntity, { organizationId });
    const credentials = await em.find(AgentCredentialEntity, { organizationId }, { fields: ["agentId", "kind", "enabled", "updatedAt"] });
    const channels = new Map((await em.find(ChannelEntity, { organizationId }, { fields: ["kind"] })).map(({ id, kind }) => [id, kind]));
    const links = channels.size ? await em.find(ChannelAccountEntity, { organizationId, state: "linked" }, { orderBy: { createdAt: "asc", id: "asc" } }) : [];
    const teamMembers = teams.length ? await em.find(TeamMembershipEntity, { teamId: { $in: teams.map((team) => team.id) } }) : [];
    return {
      organizationId, identity: { mode: auth.mode, issuer: auth.mode === "oidc" ? auth.issuer : null, selfMembershipId: current.membershipId },
      inactiveMemberships: people(false), memberships: people(true),
      teams: teams.map(({ id, name, enabled }) => ({ id, name, enabled })),
      teamMembers: teamMembers.map(({ id, teamId, membershipId }) => ({ id, teamId, membershipId })),
      // Accounts outside Taskbay that people linked themselves. An administrator can end a link, and never make one.
      links: links.map(({ id, membershipId, channelId, label, externalId }) => ({ id, membershipId, channel: channels.get(channelId)!, label: label ?? externalId! })),
      grants: grants.map(({ id, agentId, skillId, subjectType, subjectId, permission, enabled }) => ({ id, agentId, skillId, subjectType, subjectId, permission, enabled })),
      credentials: credentials.map(({ agentId, kind, enabled, updatedAt }) => ({ agentId, kind, enabled, updatedAt })),
    };
  }, orm);
}
