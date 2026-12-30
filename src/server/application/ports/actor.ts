import type { OrganizationRole, Principal } from "./identity";

/** How a person reached Taskbay. A new way in (a chat app, a service token) adds its name here before it can act. */
export type Surface = "web" | "ag-ui";
/** Why Taskbay itself acts. A closed list, so a new kind of unattended work is visible in review. Stored with every audit entry. */
export type SystemReason =
  | "command-dispatch" | "subscription" | "push" | "reconciliation" | "ingestion" | "projection-rebuild"
  | "decision-sweep" | "execution-refresh" | "escalation-sweep" | "notification-fanout"
  | "registry-import" | "provisioning";

/** A signed-in person. The private field makes the type nominal: a bare `Principal`, a literal or a spread copy is not one. */
export class PersonActor implements Readonly<Principal> {
  readonly kind = "person";
  readonly #made = true;
  readonly userId: string; readonly organizationId: string; readonly membershipId: string; readonly displayName: string; readonly role: OrganizationRole;
  private constructor(principal: Principal, readonly surface: Surface) {
    ({ userId: this.userId, organizationId: this.organizationId, membershipId: this.membershipId, displayName: this.displayName, role: this.role } = principal);
    void this.#made; Object.freeze(this);
  }
  static of(principal: Principal, surface: Surface) { return new PersonActor(principal, surface); }
}
export class SystemActor {
  readonly kind = "system";
  readonly #made = true;
  private constructor(readonly reason: SystemReason) { void this.#made; Object.freeze(this); }
  static of(reason: SystemReason) { return new SystemActor(reason); }
}
export type Actor = PersonActor | SystemActor;
export const personActor = (principal: Principal, surface: Surface) => PersonActor.of(principal, surface);
export const systemActor = (reason: SystemReason) => SystemActor.of(reason);
