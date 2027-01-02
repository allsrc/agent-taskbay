import type { Actor } from "./actor";
import type { AuditLog } from "./audit-log";
import type { ChannelRepository } from "./channels";
import type { OrganizationRole } from "./identity";
import type { AccessGrant } from "./security";

export type AccessAdminCode = "invalid" | "needs_oidc" | "yourself" | "last_administrator" | "account_disabled" | "unknown_person" | "person_deactivated"
  | "unknown_team" | "team_disabled" | "team_name_taken" | "unknown_agent" | "unknown_skill" | "unknown_subject" | "unknown_grant";

/** A refusal the administrator can act on. Fixed text only, never provider or database output, so it may be shown. */
export class AccessAdminError extends Error {
  constructor(message: string, readonly status: number, readonly code: AccessAdminCode) { super(message); this.name = "AccessAdminError"; }
}

export interface Member {
  id: string; userId: string; role: OrganizationRole; enabled: boolean;
  /** False when the person's account is turned off in the database, for every organization. */
  accountEnabled: boolean;
}
export interface PeopleRepository {
  /** Whom a sign-in provider knows by this ID. Whoever adds the same ID at the same time waits for this transaction. */
  findByIdentity(issuer: string, subject: string): Promise<{ userId: string; accountEnabled: boolean } | undefined>;
  addPerson(person: { issuer: string; subject: string; displayName: string }): Promise<string>;
  find(organizationId: string, membershipId: string): Promise<Member | undefined>;
  findByUser(organizationId: string, userId: string): Promise<Member | undefined>;
  addMember(organizationId: string, member: { userId: string; role: OrganizationRole }): Promise<string>;
  /** Writes role and `enabled`. Turning a membership off or on ends its sessions, so an old one never comes back to life. */
  save(member: Member): Promise<void>;
}

export interface Team { id: string; name: string; enabled: boolean }
export interface TeamRepository {
  find(organizationId: string, teamId: string): Promise<Team | undefined>;
  enabled(organizationId: string): Promise<Team[]>;
  add(organizationId: string, name: string): Promise<Team>;
  save(team: Team): Promise<void>;
  /** Both answer whether anything changed. */
  addMember(teamId: string, membershipId: string): Promise<boolean>;
  removeMember(teamId: string, membershipId: string): Promise<boolean>;
}

export type NewGrant = Omit<AccessGrant, "id" | "organizationId" | "enabled">;
export interface GrantRepository {
  /** What the grant names that is not there: an enabled agent, a skill on its public card, or the enabled person or team. */
  missing(organizationId: string, grant: NewGrant): Promise<"agent" | "skill" | "subject" | undefined>;
  find(organizationId: string, grantId: string): Promise<AccessGrant | undefined>;
  /** An enabled grant that says exactly the same. */
  findSame(organizationId: string, grant: NewGrant): Promise<AccessGrant | undefined>;
  add(organizationId: string, grant: NewGrant): Promise<AccessGrant>;
  disable(grantId: string): Promise<void>;
}

export interface AccessAdministrationPorts {
  /** The person or program as they are now, not as they were when the request arrived. */
  actor: Actor;
  /** Memberships that can administer the organization: enabled, with the role `admin` and an enabled account. */
  administrators: readonly string[];
  people: PeopleRepository; teams: TeamRepository; grants: GrantRepository; audit: AuditLog;
  /** For the links of somebody who leaves. */
  channels: ChannelRepository;
}
/** Runs one change in a transaction that locks the organization, so changes to one organization follow each other. */
export interface AccessAdministrationUnitOfWork {
  run<T>(actor: Actor, organizationId: string, work: (ports: AccessAdministrationPorts) => Promise<T>): Promise<T>;
}
