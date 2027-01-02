import type { Actor, PersonActor } from "./actor";
import type { AgentPermission } from "./security";

/** What one actor may see and do, loaded once for a unit of work. */
export interface Access {
  readonly actor: Actor;
  /** The agents and skills whose tasks are visible; "all" for administrators and Taskbay itself. */
  readonly scope: "all" | ReadonlyArray<{ agentId: string; skillId: string | null }>;
  allows(agentId: string, permission: AgentPermission, skillId?: string | null): boolean;
  discovers(agentId: string): boolean;
  /** Throws `AuthorizationError` (403). Never passes "operate" for a system actor. */
  require(agentId: string, permission: AgentPermission, skillId?: string | null): void;
}

export interface PersonAccess extends Access { readonly actor: PersonActor }
