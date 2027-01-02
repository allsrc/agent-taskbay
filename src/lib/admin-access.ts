import type { ChannelKind } from "@/shared/channel-types";

/** Shapes returned by `GET /api/admin/security`, and the pure reading of them the Admin screens share. */
export interface SecurityView {
  organizationId: string;
  /** How people sign in. Only OIDC deployments can add people; local development has the one built-in administrator. */
  identity: { mode: "development" | "oidc"; issuer: string | null; selfMembershipId: string };
  /** People who were turned off. They keep their history and can be reactivated. */
  inactiveMemberships: Array<{ id: string; name: string; role: string }>;
  teams: Array<{ id: string; name: string; enabled: boolean }>;
  memberships: Array<{ id: string; name: string; role: string }>;
  teamMembers: Array<{ id: string; teamId: string; membershipId: string }>;
  grants: Array<{ id: string; subjectType: string; subjectId: string; agentId: string; skillId: string | null; permission: string; enabled: boolean }>;
  credentials: Array<{ agentId: string; kind: string; enabled: boolean; updatedAt: string }>;
  /** Accounts in Slack and the like, and addresses, that people linked themselves. */
  links: Array<{ id: string; membershipId: string; channel: ChannelKind; label: string }>;
}

export type Grant = SecurityView["grants"][number];

/** Why a person holds a grant: given to everyone, to one of their teams, or to them directly. */
export interface EffectiveGrant extends Grant {
  via: "organization" | "team" | "person";
  /** The team's name when `via` is "team". */
  teamName?: string;
}

export const ROLE_ORDER = ["admin", "operator", "viewer"] as const;

export const ROLE_HELP: Record<string, string> = {
  admin: "Manages the organization and reaches every agent.",
  operator: "Works with the agents they are granted: read, and send, answer or cancel with an operate grant.",
  viewer: "Reads the agents they are granted. Cannot send, answer or cancel.",
};

/** Whether a grant applies now. A paused one was not revoked: it applies again as soon as its reason is gone. */
export type GrantStanding = "in_effect" | "revoked" | "team_disabled" | "person_deactivated" | "agent_removed";

export const PAUSED_BECAUSE: Record<Exclude<GrantStanding, "in_effect" | "revoked">, string> = {
  team_disabled: "The team is disabled", person_deactivated: "The person is deactivated", agent_removed: "The agent was removed",
};

/** The one rule for "in effect", for every list and count. `agentIds` are the connected agents; leave it out until they have loaded. */
export function grantStanding(view: SecurityView, grant: Grant, agentIds?: ReadonlySet<string>): GrantStanding {
  if (!grant.enabled) return "revoked";
  if (agentIds && !agentIds.has(grant.agentId)) return "agent_removed";
  if (grant.subjectType === "team" && !view.teams.some((team) => team.id === grant.subjectId && team.enabled)) return "team_disabled";
  if (grant.subjectType === "membership" && !view.memberships.some((member) => member.id === grant.subjectId)) return "person_deactivated";
  return "in_effect";
}

const enabledTeamsOf = (view: SecurityView, membershipId: string) =>
  view.teams.filter((team) => team.enabled && view.teamMembers.some((link) => link.teamId === team.id && link.membershipId === membershipId));

/**
 * The grants in effect for one person, through the organization, their teams and their own membership. A viewer never operates,
 * whatever a grant says, so for them every grant reads as `read`.
 */
export function effectiveGrants(view: SecurityView, membershipId: string, agentIds?: ReadonlySet<string>): EffectiveGrant[] {
  const teams = new Map(enabledTeamsOf(view, membershipId).map((team) => [team.id, team.name]));
  const viewer = view.memberships.find((member) => member.id === membershipId)?.role === "viewer";
  const found: EffectiveGrant[] = [];
  for (const granted of view.grants) {
    if (grantStanding(view, granted, agentIds) !== "in_effect") continue;
    const grant = viewer ? { ...granted, permission: "read" } : granted;
    if (grant.subjectType === "organization") found.push({ ...grant, via: "organization" });
    else if (grant.subjectType === "membership" && grant.subjectId === membershipId) found.push({ ...grant, via: "person" });
    else if (grant.subjectType === "team" && teams.has(grant.subjectId)) found.push({ ...grant, via: "team", teamName: teams.get(grant.subjectId) });
  }
  return found;
}

/** The names of the enabled teams a person belongs to. */
export const teamsOf = (view: SecurityView, membershipId: string): string[] => enabledTeamsOf(view, membershipId).map((team) => team.name);

/** Counts for the Admin overview. */
export function overviewCounts(view: SecurityView, agentIds?: ReadonlySet<string>) {
  const byRole = Object.fromEntries(ROLE_ORDER.map((role) => [role, view.memberships.filter((member) => member.role === role).length]));
  return {
    people: view.memberships.length,
    byRole,
    teams: view.teams.filter((team) => team.enabled).length,
    grants: view.grants.filter((grant) => grantStanding(view, grant, agentIds) === "in_effect").length,
    credentials: view.credentials.filter((credential) => credential.enabled).length,
  };
}

/** A person's name, whether or not they are active. */
export function personName(view: SecurityView, membershipId: string): string {
  return [...view.memberships, ...view.inactiveMemberships].find((member) => member.id === membershipId)?.name ?? "Unknown person";
}

/** How a grant's recipient reads in a list. */
export function recipientName(view: SecurityView, grant: Pick<Grant, "subjectType" | "subjectId">): string {
  if (grant.subjectType === "organization") return "Everyone in the organization";
  if (grant.subjectType === "team") return `Team: ${view.teams.find((team) => team.id === grant.subjectId)?.name ?? "unknown"}`;
  return personName(view, grant.subjectId);
}
