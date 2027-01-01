import { MAX_OUTSIDE } from "./channel-model";

export interface AudienceInput {
  event: "approval.requested" | "approval.revised" | "approval.assigned" | "approval.unanswered" | "approval.expiring" | "task.needs_input";
  /** Everyone who may act now: eligible and not barred. */
  may: readonly string[];
  /** Whoever caused the event is never told about it, but still counts as somebody who may act. */
  causedBy: string | null;
  assigned: string | null;
  /** The members of the agent's approval team, as `approvalTeam` reads them. Null: the agent has none, or its team is turned off. */
  team: readonly string[] | null;
  /** Every administrator, also those who are barred. */
  administrators: readonly string[]; expiresAt: Date | null; now: Date;
}
export interface Audience {
  /** Told in Taskbay. */
  people: readonly string[];
  /** Those of them who also get a message outside. */
  outside: readonly string[];
  /** When everyone else is told, if nobody has decided. */
  widenAt: Date | null;
  /** "administrators": the person it is assigned to cannot decide it any more, and an administrator can. "nobody": nobody can act, so administrators are told that. */
  why: "assigned" | "administrators" | "team" | "everyone" | "nobody";
}
const HOUR = 3_600_000;
const few = (people: readonly string[]) => people.length <= MAX_OUTSIDE ? people : [];

/** Who is told. It never says who may decide: everyone who may review still finds the approval in Taskbay. */
export function audienceFor(input: AudienceInput): Audience {
  const { may, assigned, now, expiresAt, administrators } = input;
  const told = (why: Audience["why"], people: readonly string[], outside: readonly string[], widenAt: Date | null = null): Audience => {
    const without = (list: readonly string[]) => list.filter((person) => person !== input.causedBy);
    return { why, people: without(people), outside: without(outside), widenAt };
  };
  if (assigned && may.includes(assigned)) return told("assigned", [assigned], [assigned]);
  // Without the assignee the request is open to administrators only.
  const able = assigned ? may.filter((person) => administrators.includes(person)) : may;
  // Also told if they caused it: they can add a reviewer.
  if (!able.length) return { why: "nobody", people: administrators, outside: few(administrators), widenAt: null };
  if (assigned) return told("administrators", able, few(able));
  const team = may.filter((person) => input.team?.includes(person)), others = may.filter((person) => !team.includes(person));
  // The rest of a large group is told in Taskbay only.
  if (team.length && input.event === "approval.unanswered") return told("everyone", others, may.length <= MAX_OUTSIDE ? others : []);
  if (!team.length || input.event === "approval.expiring") return told("everyone", may, may.length <= MAX_OUTSIDE ? may : few(team));
  const wait = Math.min(HOUR, expiresAt ? (expiresAt.getTime() - now.getTime()) / 2 : HOUR);
  return told("team", team, few(team), input.event !== "task.needs_input" && team.length < may.length ? new Date(now.getTime() + wait) : null);
}
