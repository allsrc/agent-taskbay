import type { EntityManager } from "@mikro-orm/core";
import { DatabaseIdentityRepository } from "../adapters/db/identity-repository";
import { DatabaseAccessPolicyRepository } from "../adapters/db/security-repository";
import type { Access, PersonAccess } from "../application/ports/access";
import { personActor, type Actor, type PersonActor } from "../application/ports/actor";
import { AuthenticationError } from "../application/ports/identity";
import { AccessPolicy, SystemAccess } from "../application/services/access-policy";

/**
 * Loads what an actor may see and do, once for a unit of work. The only loader. A person's membership is read again, so
 * someone who was deactivated or demoted since the actor was made has only what they hold now.
 */
export async function accessFor(em: EntityManager, actor: PersonActor): Promise<PersonAccess>;
export async function accessFor(em: EntityManager, actor: Actor): Promise<Access>;
export async function accessFor(em: EntityManager, actor: Actor): Promise<Access> {
  switch (actor.kind) {
    case "system": return new SystemAccess(actor);
    case "person": {
      const now = await new DatabaseIdentityRepository(em).resolveMembership(actor.membershipId);
      if (!now || now.userId !== actor.userId || now.organizationId !== actor.organizationId) throw new AuthenticationError();
      const current = personActor(now, actor.surface);
      // An administrator needs no grants.
      return new AccessPolicy(current, current.role === "admin" ? [] : await new DatabaseAccessPolicyRepository(em).grantsFor(current));
    }
    default: throw new Error(`Unknown kind of actor: ${String((actor satisfies never as { kind?: unknown }).kind)}`);
  }
}
