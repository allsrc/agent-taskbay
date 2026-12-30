import { describe, expect, it } from "vitest";
import type { PersonAccess } from "./access";
import { personActor, systemActor, type Actor, type PersonActor } from "./actor";
import type { Principal } from "./identity";

const principal: Principal = { userId: "u", organizationId: "o", membershipId: "m", displayName: "D", role: "operator" };

/** Never called: `npm run typecheck` fails when one of these starts to compile. */
export function refusedByTheTypeCheck(need: (actor: PersonActor) => void, access: PersonAccess) {
  const actor = personActor(principal, "web");
  need(actor); need(access.actor);
  // @ts-expect-error A bare principal does not say how the person came in.
  need(principal);
  // @ts-expect-error A literal is not an actor.
  need({ ...principal, kind: "person", surface: "web" });
  // @ts-expect-error A copy with another user ID is not that user.
  need({ ...actor, userId: "other" });
  // @ts-expect-error Taskbay itself is not a person.
  need(systemActor("ingestion"));
  // @ts-expect-error A new way in must be named first.
  personActor(principal, "slack");
  // @ts-expect-error So must a new kind of unattended work.
  systemActor("curiosity");
  const either: Actor = systemActor("push");
  // @ts-expect-error An actor may be Taskbay itself, which has no user ID.
  void either.userId;
}

describe("actors", () => {
  it("carries the person and the way in, and cannot be changed", () => {
    const actor = personActor(principal, "ag-ui");
    expect(actor).toMatchObject({ kind: "person", surface: "ag-ui", ...principal });
    expect(() => { (actor as { role: string }).role = "admin"; }).toThrow(TypeError);
  });
  it("names why Taskbay itself acts", () => {
    const actor = systemActor("escalation-sweep");
    expect(actor).toMatchObject({ kind: "system", reason: "escalation-sweep" });
    expect(() => { (actor as { reason: string }).reason = "push"; }).toThrow(TypeError);
  });
  it("copies nothing else from what it was given", () => {
    expect(Object.keys(personActor({ ...principal, token: "secret" } as Principal, "web")).sort())
      .toEqual(["displayName", "kind", "membershipId", "organizationId", "role", "surface", "userId"]);
  });
});
