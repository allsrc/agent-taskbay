import { describe, expect, it } from "vitest";
import type { ShareAction } from "./channel-model";
import { cardView, chatRefusal, exactAction, type CardFacts } from "./card-view";
import type { DecisionRequestRecord, ProposedAction } from "./decision-model";
import type { JsonValue } from "./persistence-model";

const now = new Date("2027-01-10T10:00:00Z");
const message = (text: string, data?: Record<string, JsonValue>): ProposedAction => ({ kind: "send_message", text, ...(data ? { data } : {}) });
const agent = (name: string, shareAction: ShareAction = "stated") => ({ name, shareAction });
const request: DecisionRequestRecord = { id: "r", organizationId: "o", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: "pending", requestKey: "k", title: "Refund", summary: "Order 1",
  risk: "medium", policy: { allowedOutcomes: ["approve", "reject", "edit"], separationOfDuties: true }, requesterUserId: null, assignedMembershipId: null, currentRevision: 1,
  expiresAt: new Date(now.getTime() + 60_000), createdAt: now, updatedAt: now, version: 1 };
type Over = Partial<Omit<CardFacts, "request">> & { request?: Partial<DecisionRequestRecord> };
const facts = (over: Over = {}): CardFacts => ({ clickKey: "k", revision: 1, edition: 3, action: message("Refund 40 EUR"), agent: agent("Refunds"), person: { why: null }, decided: null, delivery: null,
  askedBefore: null, requestedBy: null, writtenBy: null, channel: { takesPresses: true, heard: true }, reply: null, ...over, request: { ...request, ...over.request } });
/** What two platforms leave unchanged. */
const slack = (text: string) => text.length <= 2700 && !/:(?!\d\d:)[a-z0-9_+'-]+:|&(amp|lt|gt);/.test(text), teams = (text: string) => text.length <= 8000 && !text.includes("{{");
const view = (over: Over = {}, shows = slack) => cardView(facts(over), { shows, origin: "https://taskbay.test", now });

describe("what a card in a chat says", () => {
  it("shows the whole action with the buttons, under labels of our own", () => {
    expect(view()).toMatchObject({ heading: "Approval needed", agentName: "Refunds", title: "Refund", edition: 3, note: null, url: "https://taskbay.test/approvals/r",
      facts: [["Risk", "medium"], ["Requested by", "the agent"], ["Version", "1"]], decide: [["Written by the agent", "Order 1"], ["Sent to the agent, exactly", "Refund 40 EUR"]] });
    expect(view({ request: { summary: "" }, action: message("Refund", { eur: 40 }) }).decide).toEqual([["Sent to the agent, exactly", "Refund"], ["Data sent with it", '{"eur":40}']]);
  });

  it("says that a person asks, and who wrote another version than the first", () => {
    const asks = view({ request: { requesterUserId: "alice" }, requestedBy: "Alice \u202EWeber", writtenBy: "Alice" });
    expect([asks.facts, asks.decide?.[0]]).toEqual([[["Risk", "medium"], ["Requested by", "Alice [U+202E]Weber"], ["Version", "1"]], ["Written by the person who asks", "Order 1"]]);
    expect(view({ revision: 2, request: { currentRevision: 2 }, writtenBy: "Bob\nApproved" })).toMatchObject({ facts: [["Risk", "medium"], ["Requested by", "the agent"], ["Version", "2, written by Bob Approved"]], decide: [["Written by the agent", "Order 1"], expect.anything()] });
  });

  it.each<[string, Over]>([
    ["it is closed", { request: { status: "rejected" } }], ["it ran out", { request: { expiresAt: now } }], ["there is a newer version", { request: { currentRevision: 2 } }],
    ["the link ended", { person: null }], ["the person may not decide", { person: { why: "You started this work" } }],
    ["the risk is high", { request: { risk: "high" } }], ["the risk is high, however much is shared", { request: { risk: "high" }, agent: agent("R", "unstated") }],
    ["the agent states no risk", { request: { risk: "unstated" } }], ["nothing is shared", { agent: agent("R", "never") }],
    ["the policy asks for an edit", { request: { policy: { allowedOutcomes: ["edit"], separationOfDuties: true } } }],
    ["the platform was never heard", { channel: { takesPresses: true, heard: false } }], ["the channel is off", { channel: { takesPresses: false, heard: true } }],
    ["it is a form", { action: { kind: "send_data", form: {}, values: {} } }], ["the text is too long", { action: message("x".repeat(3000)) }],
    ["two spaces could be folded", { action: message("rm -rf  /") }], ["empty lines could hide the end", { action: message(`Refund 5 EUR${"\n".repeat(200)}and 5000 EUR`) }], ["it has a tab", { action: message("a\tb") }],
    ["lines with one space could hide the end", { action: message(`Refund 5 EUR${"\n ".repeat(200)}\nand 5000 EUR`) }], ["one of three line breaks is followed by a space", { action: message("a\n\n \nb") }],
    ["a number was rounded", { action: message("a", { n: 9007199254740992 }) }], ["a rounded number lies deep", { action: message("a", { list: [{ n: 9007199254740992 }] }) }],
    ["the data hides something", { action: message("a", { n: "\u202E1" }) }], ["the summary is too long", { request: { summary: "y".repeat(3000) } }],
    ["the summary runs backwards", { request: { summary: "Pay \u202E001" } }], ["the title forges a line", { request: { title: "Refund\nRisk: low\nApproved by security" } }],
    ["the title runs backwards", { request: { title: "Pay \u202E001" } }], ["the agent's name hides something", { agent: agent("Bank\u200B") }],
    ["the platform would draw an emoji", { action: message("delete :white_check_mark:") }], ["the platform would decode it", { action: message("delete &lt;b&gt;") }],
  ])("has no buttons when %s", (_when, over) => { expect(view(over).decide).toBeNull(); });
  it("has no buttons when the platform would change the title", () => { expect(view({ request: { title: "Pay {{DATE(2026-01-01)}}" } }, teams).decide).toBeNull(); });

  it("has buttons without a stated risk only where an administrator allowed that, and says so", () => {
    const allowed = view({ request: { risk: "unstated" }, agent: agent("R", "unstated") });
    expect(allowed.decide).not.toBeNull();
    expect(allowed.facts[0]).toEqual(["Risk", "not stated"]);
    expect(view({ request: { risk: "unstated" } }).note).toBe("Risk not stated: decide this in Agent Taskbay.");
  });
  it("has buttons for a request that was stored without a rejection, because that is always possible", () => {
    expect(view({ request: { policy: { allowedOutcomes: ["approve"], separationOfDuties: true } } }).decide).not.toBeNull();
  });

  it.each(["\u0378", "\uFDD0", "\u{10FFFF}", "\uE000", "\uF8FF", "\u{F0000}", "\uFFFC", "\u{13440}", "\u{13441}", "\u{13442}", "\u{16FE4}", "\u{1BC9D}", "\u{1D159}", "\u{1D173}", "\uFFA0", "\u3000", "\u1680", "\u200B", "\u202E", "\u3164", "\u115F", "\u2800", "\u00A0", "\u2003", "\u034F", "\uFE0F", "\u17B4", "\u{E0100}", "\u{E0041}", "\u2028", "\uD800", "\r"]
    .map((character) => [character.codePointAt(0)!.toString(16), character]))("refuses the hidden character U+%s", (_code, character) => { expect(exactAction(message(`a${character}b`))).toBeNull(); });
  it.each(["Größe über 40 €", "承認してください", "الموافقة على الطلب", "ok \u2705", "אשר את הבקשה", "अनुरोध स्वीकृत करें", "அனுமதி", "อนุมัติคำขอ", "សូមអនុម័ត", "အတည်ပြုပါ", "승인해 주세요", "请批准", "Việt Nam", "cafe\u0301", "👍🏽 🇩🇪 🎉", "a\n\nb\n c", "1 + 1 ≠ 3 \u{1D538}", "a\nb\n\nc", "at 10:20:30", "https://x.test/a?b=1"])("shows %j", (text) => { expect(view({ action: message(text) }).decide).not.toBeNull(); });
  it("does not take text that looks like a label for one", () => {
    expect(exactAction(message('Pay\n\nData sent with it\n{"n":5}'))).not.toEqual(exactAction(message("Pay", { n: 5 })));
  });

  it("leaves no title where nothing is shared, and nothing at all when the person may not read it", () => {
    const closed = view({ agent: agent("Refunds", "never"), request: { title: "drop table" } });
    expect([closed.title, JSON.stringify(closed).includes("drop table"), closed.agentName]).toEqual(["", false, "Refunds"]);
    expect(JSON.stringify(view({ person: null, request: { title: "drop table" } }))).not.toMatch(/drop table|Refunds|Order/);
  });
  it("names hidden characters where nobody decides", () => { expect(view({ request: { title: "Pay \u202E001\nx" } }).title).toBe("Pay [U+202E]001 x"); });

  it("says what became of it", () => {
    const by = (outcome: "approve" | "edit" | "reject" | "request_changes") => ({ outcome, by: "Anna Weber" });
    expect(view({ request: { status: "approved" }, decided: by("approve"), delivery: "succeeded" })).toMatchObject({ heading: "Approved", facts: [["By", "Anna Weber"], ["Version", "1"]], note: null, decide: null });
    expect(view({ request: { status: "approved" }, decided: by("edit") }).heading).toBe("Edited and approved");
    expect(view({ request: { status: "changes_requested" }, decided: by("request_changes") }).heading).toBe("Sent back for changes");
    for (const delivery of ["failed", "uncertain"] as const) expect(view({ request: { status: "approved" }, decided: by("approve"), delivery }).note).toBe("The agent may not have received this. Open Agent Taskbay.");
    expect(view({ request: { currentRevision: 2 } }).heading).toBe("Replaced by a newer version");
  });
  it("says that a late press did not count, and offers the buttons again", () => {
    const late = view({ reply: "late" });
    expect([late.note, late.decide !== null]).toEqual(["Taskbay could not record this in time. Nothing was decided. Please decide again.", true]);
    expect(view({ reply: "outdated" }).note).toBeNull();
  });

  it("gives the decision service the same rule", () => {
    const refused = (over: Over) => chatRefusal(facts(over)) !== null;
    expect([{}, { request: { risk: "high" as const } }, { request: { risk: "unstated" as const } }, { agent: agent("R", "never") }, { action: { kind: "send_data" as const, form: {}, values: {} } }].map(refused)).toEqual([false, true, true, true, true]);
  });
});
