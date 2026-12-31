import type { Access, PersonAccess } from "../ports/access";
import type { SystemActor } from "../ports/actor";
import type { Principal } from "../ports/identity";
import type { AccessGrant, AgentPermission } from "../ports/security";
import { authorize } from "./authorization";
import { AuthorizationError } from "../ports/identity";

/** Fail closed. A skill grant never authorizes an unrestricted generic send. For a `PersonActor` this is their `PersonAccess`. */
export class AccessPolicy<P extends Principal = Principal> {
  constructor(readonly actor: P, readonly grants: AccessGrant[]) {}
  get principal(): P { return this.actor; }
  get scope(): Access["scope"] {
    if (this.actor.role === "admin") return "all";
    return this.grants.filter((grant) => grant.enabled && grant.organizationId === this.actor.organizationId)
      .map(({ agentId, skillId }) => ({ agentId, skillId }));
  }
  allows(agentId: string, permission: AgentPermission, skillId: string | null = null): boolean {
    if (permission === "operate" && this.principal.role === "viewer") return false;
    if (this.principal.role === "admin") return true;
    return this.grants.some((grant) => grant.enabled && grant.organizationId === this.principal.organizationId &&
      grant.agentId === agentId && (permission === "read" || grant.permission === "operate") &&
      (grant.skillId === null || (skillId !== null && grant.skillId === skillId)));
  }
  discovers(agentId: string): boolean {
    return this.principal.role === "admin" || this.grants.some((grant) => grant.enabled &&
      grant.organizationId === this.principal.organizationId && grant.agentId === agentId);
  }
  require(agentId: string, permission: AgentPermission, skillId: string | null = null) {
    authorize(this.principal, permission);
    if (!this.allows(agentId, permission, skillId)) throw new AuthorizationError();
  }
  filterCard(agentId: string, card: Record<string, unknown>) { return filterCard(this, agentId, card); }
}

/** Taskbay itself: reads everything for its own jobs, and never sends to an agent. */
export class SystemAccess implements Access {
  readonly scope = "all";
  constructor(readonly actor: SystemActor) {}
  allows(_agentId: string, permission: AgentPermission) { return permission === "read"; }
  discovers() { return true; }
  require(agentId: string, permission: AgentPermission) { if (!this.allows(agentId, permission)) throw new AuthorizationError(); }
}

/** For work that only a person may do, such as sending to an agent. */
export function personAccess(access: Access): PersonAccess {
  if (access.actor.kind !== "person") throw new AuthorizationError();
  return access as PersonAccess;
}

/** The card as this actor may see it. */
export function filterCard(access: Pick<Access, "allows">, agentId: string, card: Record<string, unknown>): Record<string, unknown> {
  if (access.allows(agentId, "read")) return card;
  // A partial catalog view cannot disclose other skills in examples, metadata or a signature payload.
  const skills = Array.isArray(card.skills) ? card.skills.filter((skill) => skill && typeof skill === "object" &&
    typeof (skill as {id?: unknown}).id === "string" && access.allows(agentId, "read", (skill as {id: string}).id)) : [];
  return { name: card.name, description: "Restricted skill access", version: card.version,
    supportedInterfaces: card.supportedInterfaces, capabilities: {streaming: (card.capabilities as {streaming?: boolean})?.streaming},
    defaultInputModes: card.defaultInputModes, defaultOutputModes: card.defaultOutputModes, skills,
    access: { requiresSkill: true } };
}
