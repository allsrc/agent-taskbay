import { describe, expect, it } from "vitest";
import type { AgentApprovalsView } from "@/shared/agent-approvals";
import type { PersonalChannelKind, ToldView } from "@/shared/channel-types";
import { audienceText, audienceWarning, laterText, shareText, toldText } from "./approval-channels";
import { formatClock, formatDateTime } from "./format-time";

const at = (hours: number, minutes = 0, day = 9) => new Date(2026, 2, day, hours, minutes).toISOString(), now = Date.parse(at(14, 30));
describe("who was told about an approval", () => {
  const row = (extra: Partial<ToldView["sent"][number]>) => toldText({ name: "Ada", channel: "slack", version: 1, state: "waiting", sentAt: null, dueAt: null, errorCode: null, ...extra }, now);
  it("says where and when, with the date only if that was not today", () => {
    expect(row({ state: "sent", sentAt: at(14, 1) })).toBe(`Slack, ${formatClock(at(14, 1), now)}`);
    expect(formatClock(at(14, 1), now)).toBe(new Date(2026, 2, 9, 14, 1).toLocaleTimeString(undefined, { timeStyle: "short" }));
    expect(row({ state: "sent", sentAt: at(14, 1, 8) })).toBe(`Slack, ${formatDateTime(at(14, 1, 8))}`);
  });
  it("never says of a mail that it was sent", () => {
    expect(row({ channel: "email", version: null, state: "sent", sentAt: at(14, 1) })).toBe(`email, accepted by the mail server ${formatClock(at(14, 1), now)}`);
  });
  it("says until when a message waits only if a rule says so, and why", () => {
    expect(row({ dueAt: at(7, 0, 10), errorCode: "quiet_hours" })).toBe(`Slack, waiting until ${formatDateTime(at(7, 0, 10))} (quiet hours)`);
    expect(row({ dueAt: at(15, 10), errorCode: "many_cards" })).toBe(`Slack, waiting until ${formatClock(at(15, 10), now)} (this agent sent 20 in an hour)`);
    for (const extra of [{}, { dueAt: at(14, 31) }, { dueAt: at(14, 35), errorCode: "unclear" as const }, { dueAt: at(7), errorCode: "quiet_hours" as const }]) expect(row(extra), JSON.stringify(extra)).toBe("Slack, waiting");
  });
  it("says why somebody was not written to", () => {
    expect(row({ state: "not_sent", errorCode: "person_gone" })).toBe("Slack, not sent: Slack cannot reach this account.");
    expect([row({ state: "not_sent" }), row({ state: "not_needed" })]).toEqual(["Slack, not sent", "Slack, not needed any more"]);
  });
});

describe("who is told about the next approval of an agent", () => {
  const people = (names: string[], channels: Record<string, PersonalChannelKind[]> = {}) => names.map((name) => ({ name, channels: channels[name] ?? [] }));
  const view = (names: string[], extra: Partial<AgentApprovalsView> = {}, channels?: Record<string, PersonalChannelKind[]>): AgentApprovalsView => ({ kinds: ["slack", "email"], shareAction: "never", skillOnly: false, why: "everyone", total: names.length, others: 0, people: people(names, channels),
    outside: Object.keys(channels ?? {}).length, choice: { team: null, teams: [] }, ...extra });
  const finance = (enabled = true) => ({ team: { id: "t", name: "Finance", enabled }, teams: [] });
  it("names up to three people, and counts the rest", () => {
    const says = (names: string[]) => audienceText(view(names, { kinds: [] }), true);
    expect([says(["Ada"]), says(["Ada", "Ben"]), says(["Ada", "Ben", "Cy"]), says(["Ada", "Ben", "Cy", "Di", "Eve", "Flo"])]).toEqual(["Now this tells Ada.", "Now this tells Ada and Ben.", "Now this tells Ada, Ben and Cy.", "Now this tells Ada, Ben and 4 others."]);
    expect(says([])).toBe("Nobody can review approvals of this agent now.");
    expect(audienceText(view(["Ada", "Ben"], { kinds: [], why: "team", choice: undefined }), false)).toBe("New approvals of this agent tell Ada and Ben first.");
  });
  it("says how many of them are reached outside Taskbay, and where", () => {
    const says = (names: string[], channels?: Record<string, PersonalChannelKind[]>) => audienceText(view(names, {}, channels), true).replace(/^[^.]+\. /, "");
    expect(says(["Ada", "Ben", "Cy", "Di"], { Ada: ["slack"], Ben: ["slack", "email"], Cy: ["slack"] })).toBe("3 of them are reached in Slack and 1 by email.");
    expect([says(["Ada", "Ben"], { Ben: ["email"] }), says(["Ada", "Ben"])]).toEqual(["1 of them is reached by email.", "None of them is reached outside Taskbay yet."]);
    expect([says(["Ada"], { Ada: ["slack", "email"] }), says(["Ada"])]).toEqual(["Reached in Slack and by email.", "Not reached outside Taskbay yet."]);
  });
  const many = (count: number, extra: Partial<AgentApprovalsView>) => view(Array.from({ length: 25 }, (_, index) => `P${index}`), { total: count, ...extra });
  it("warns when so many would be told that nobody gets a message outside", () => {
    expect(audienceWarning(many(38, {}))).toBe("38 people can review this agent and no team is set, so nobody gets a message outside Taskbay. Choose a team.");
    expect(audienceWarning(many(500, { why: "team", choice: finance() }))).toBe("500 people of this team can review this agent, so nobody gets a message outside Taskbay. Choose a smaller one.");
    expect(audienceText(many(38, {}), true), "nothing else about it").toBe("Now this tells P0, P1 and 36 others.");
    expect([audienceWarning(many(25, {})), audienceWarning(many(38, { kinds: [] }))]).toEqual([null, null]);
  });
  it("warns when the team does nothing", () => {
    expect(audienceWarning(view(["Ada"], { choice: finance() }))).toBe("Nobody in Finance can review this agent now. Everyone who can review is told instead.");
    expect(audienceWarning(view(["Ada"], { choice: finance(false) }))).toBe("The team Finance is disabled. Everyone who can review is told instead.");
    expect(audienceWarning(many(38, { choice: finance() }))).toBe("Nobody in Finance can review this agent now. Everyone who can review is told instead. Those are 38 people, so nobody gets a message outside Taskbay.");
    expect(audienceWarning(view(["Ada"], { why: "team", choice: finance() }))).toBeNull();
  });
  it("says what happens after the team only where that is different outside", () => {
    expect(laterText(view(["Ada", "Ben"], { why: "team", others: 33 }))).toBe("After that time the other 33 are told in Taskbay only.");
    expect([laterText(view(["Ada", "Ben"], { why: "team", others: 23 })), laterText(view(["Ada"], { others: 0 })), laterText(view(["Ada", "Ben"], { why: "team", others: 33, kinds: [] }))]).toEqual([null, null, null]);
  });
  it("tells people who cannot change it where approvals are decided", () => {
    expect((["never", "stated", "unstated"] as const).map((shareAction) => shareText(view(["Ada"], { shareAction })))).toEqual(["They are decided in Taskbay.",
      "They can also be decided in Slack, unless the agent says that the risk is high or does not say how high it is.", "They can also be decided in Slack, unless the agent says that the risk is high."]);
  });
});
