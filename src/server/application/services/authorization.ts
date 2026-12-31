import type { Actor } from "../ports/actor";
import { AuthorizationError, type Principal } from "../ports/identity";

export type Permission = "read" | "operate" | "administer";

/** Organization roles are the baseline; grants on agents and skills are checked by `AccessPolicy`. */
export function authorize(principal: Principal, permission: Permission) {
  if (permission === "administer" && principal.role !== "admin") throw new AuthorizationError();
  if (permission === "operate" && !["admin", "operator"].includes(principal.role)) throw new AuthorizationError();
  if (!["admin", "operator", "viewer"].includes(principal.role)) throw new AuthorizationError();
}

export const isAdministrator = (actor: Actor) => actor.kind === "person" && actor.role === "admin";
