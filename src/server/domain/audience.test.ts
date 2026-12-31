import { describe, expect, it } from "vitest";
import { audienceFor, type AudienceInput } from "./audience";

const now = new Date("2027-01-10T10:00:00Z");
const may = Array.from({ length: 40 }, (_, index) => `p${index}`), five = may.slice(0, 5);
const base: AudienceInput = { event: "approval.requested", may, causedBy: null, assigned: null, team: null, administrators: ["adm"], expiresAt: new Date(now.getTime() + 86_400_000), now };
/** Why, how many are told in Taskbay and how many outside, and after how many minutes everyone else is told. */
const told = (over: Partial<AudienceInput>) => {
  const audience = audienceFor({ ...base, ...over });
  return `${audience.why} ${audience.people.length}/${audience.outside.length} ${audience.widenAt ? (audience.widenAt.getTime() - now.getTime()) / 60_000 : "-"}`;
};

describe("who is told", () => {
  it.each<[string, Partial<AudienceInput>, string]>([
    ["40 reviewers, no team", {}, "everyone 40/0 -"],
    ["5 reviewers, no team", { may: five }, "everyone 5/5 -"],
    ["a team of 5 among 40", { team: five }, "team 5/5 60"],
    ["the same with half an hour left", { team: five, expiresAt: new Date(now.getTime() + 1_800_000) }, "team 5/5 15"],
    ["nobody of the 5 decided", { team: five, event: "approval.unanswered" }, "everyone 35/0 -"],
    ["nobody of 2 in 5 decided", { may: five, team: ["p1", "p2"], event: "approval.unanswered" }, "everyone 3/3 -"],
    ["it expires soon, a team of 5 among 40", { team: five, event: "approval.expiring" }, "everyone 40/5 -"],
    ["a team of 26", { team: may.slice(0, 26) }, "team 26/0 60"],
    ["a team that cannot review", { may: five, team: ["zz"] }, "everyone 5/5 -"],
    ["the team is everyone", { may: five, team: five }, "team 5/5 -"],
    ["a question to the owner's team never widens", { team: five, event: "task.needs_input" }, "team 5/5 -"],
    ["assigned", { assigned: "p3", team: five }, "assigned 1/1 -"],
    ["assigned to someone who lost access", { assigned: "gone" }, "nobody 1/1 -"],
    ["the same, and an administrator can decide it", { assigned: "gone", may: ["adm", ...five], administrators: ["adm", "barred"] }, "administrators 1/1 -"],
    ["nobody may", { may: [] }, "nobody 1/1 -"],
    ["nobody may, and the administrator caused it", { may: [], causedBy: "adm" }, "nobody 1/1 -"],
    ["only the person who caused it may", { may: ["me"], causedBy: "me" }, "everyone 0/0 -"],
  ])("%s", (_case, over, expected) => { expect(told(over)).toBe(expected); });
});
