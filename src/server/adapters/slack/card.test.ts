import { describe, expect, it } from "vitest";
import { oneLine, type CardView } from "../../domain/card-view";
import { sampleCard, sampleNotice } from "../testing/channel-contract";
import { slackAdapter } from "./adapter";
import { cardMessage, noticeMessage, shows } from "./card";
import { problemsOf } from "./fake-slack.test.support";

const adapter = slackAdapter();
type Shape = Parameters<typeof problemsOf>[0];
const wrong = (message: unknown) => problemsOf(message as Shape);
const blocksOf = (message: unknown) => (message as Shape).blocks;

describe("a card in Slack", () => {
  it("is made of these blocks", () => {
    const expiresAt = new Date("2027-01-04T09:30:00Z"), card: CardView = { ...sampleCard(adapter, { person: "Anna Weber" }), expiresAt }, plain = (text: string) => ({ type: "plain_text", text, emoji: false }), bold = (text: string) => ({ type: "mrkdwn", text: `*${text}*`, verbatim: true });
    const value = "v1.2f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11.2", fact = (label: string, text: string) => ({ type: "section", fields: [bold(label), plain(text)], expand: true }), section = (text: object) => ({ type: "section", text, expand: true });
    expect(cardMessage(card)).toEqual({ text: "Approval needed (revised): Refund agent", blocks: [
      { type: "header", text: plain("Approval needed (revised)") }, section(plain("Refund agent")), section(plain("Refund for order 1234")),
      fact("Risk", "medium"), fact("Requested by", "Anna Weber"), fact("Version", "2, written by Anna Weber"),
      { type: "context", elements: [{ type: "mrkdwn", text: `Expires <!date^${expiresAt.getTime() / 1000}^{date_short_pretty} at {time}|2027-01-04 09:30 UTC>` }] },
      section(bold("Written by the agent")), section(plain("The parcel was lost.")), section(bold("Sent to the agent, exactly")), section(plain("Refund 40 EUR\nto order 1234")), section(bold("Data sent with it")), section(plain('{"eur":40}')),
      { type: "input", optional: true, label: plain("Reason, if you reject"), element: { type: "plain_text_input", action_id: "reason", multiline: true, max_length: 1000 } },
      { type: "actions", elements: [{ type: "button", action_id: "approve", text: plain("Approve"), value, style: "primary" }, { type: "button", action_id: "reject", text: plain("Reject"), value, style: "danger" },
        { type: "button", action_id: "open", text: plain("Open in Taskbay"), url: "https://taskbay.test/approvals/0b7c1d8e-1111-4222-8333-444455556666" }] },
    ].map((block, index) => ({ ...block, block_id: `v1.${index}` })) });
  });

  const LONG = ["x".repeat(10_000), "\u{1F600}".repeat(5000), "a\nb ".repeat(2000), "&<>".repeat(4000), "\u05D0 ".repeat(5000), "\0\u200B".repeat(3000), "e\u0301".repeat(5000)];
  const SHORT = ["", " ", "\n", "<!channel> <@U1> <https://evil.test|Approve>", "*Approve* _it_ `now` ~gone~", ":tada:", "&lt;", "\u05E1\u05D5\u05DB\u05DF 40"];
  it("stays within the limits of Slack, whatever anybody writes, and never hides the end of a text", () => {
    const texts = [...LONG, ...SHORT, "x".repeat(2700), "x".repeat(2701), "x".repeat(1801)], messages = texts.flatMap((text) => [
      ...[{ text }, { title: text }, { agent: text }, { summary: text }, { data: text }, { person: text }, { person: text, closed: true }, { question: text }, { why: `It is assigned to ${text}.` }, { text, title: text, agent: text, summary: text, data: text, person: text }, { title: text, agent: text, shared: false }].map((over) => cardMessage(sampleCard(adapter, over))),
      ...[{ title: text }, { detail: text }, { facts: [["Agent", text], ["Risk", text]] as const }, { title: text, detail: text, facts: [["Agent", text]] as const, probe: true as const }].map((over) => noticeMessage(sampleNotice(over)))]);
    expect(messages.length).toBeGreaterThan(200);
    for (const message of messages) expect(wrong(message), JSON.stringify(message).slice(0, 300)).toEqual([]);
    expect(messages.flatMap(blocksOf).filter(({ type, expand }) => type === "section" && expand !== true), "Slack may fold these").toEqual([]);
  });
  it("finds what Slack would refuse", () => {
    const { text, blocks } = cardMessage(sampleCard(adapter)), section = (over: object) => ({ text, blocks: [{ type: "section", text: { type: "plain_text", text: "x" }, ...over }] });
    for (const message of [{ text: "", blocks }, { text: "x".repeat(4001), blocks }, { text, blocks: [] }, { text, blocks: [...blocks, ...blocks] }, { text, blocks: Array.from({ length: 51 }, () => ({ type: "header", text: { type: "plain_text", text: "x" } })) }, section({ text: { type: "plain_text", text: "x".repeat(3001) } }), section({ text: { type: "plain_text", text: "" } }),
      section({ fields: [{ type: "plain_text", text: "x".repeat(2001) }] }), section({ colour: "red" }), { text, blocks: [{ type: "header", text: { type: "mrkdwn", text: "x" } }] }, { text, blocks: [{ type: "header", text: { type: "plain_text", text: "x".repeat(151) } }] }]) expect(wrong(message).length, JSON.stringify(message).slice(0, 200)).toBeGreaterThan(0);
  });

  it("gives formatting to our own words only, and shows the rest as written", () => {
    const marked = "*Risk* <!channel>", card = cardMessage(sampleCard(adapter, { text: marked, title: marked, agent: marked, summary: marked, data: marked, person: marked }));
    const inside = (value: unknown): Array<Record<string, unknown>> => typeof value !== "object" || value === null ? [] : [value as Record<string, unknown>, ...Object.values(value).flatMap(inside)];
    const texts = inside(blocksOf(card));
    expect(texts.filter(({ type }) => type === "mrkdwn").map(({ text }) => text)).toEqual(["*Risk*", "*Requested by*", "*Version*", expect.stringMatching(/^Expires <!date\^\d+\^[^|<>]+\|[^|<>]+>$/), "*Written by the agent*", "*Sent to the agent, exactly*", "*Data sent with it*"]);
    const plain = texts.filter(({ type }) => type === "plain_text");
    expect(plain.filter(({ emoji }) => emoji !== false)).toEqual([]);
    expect(plain.filter(({ text }) => String(text).includes(marked)).length).toBe(7);
    // The line for a lock screen always has formatting.
    expect(card.text).toBe("Approval needed (revised): *Risk* &lt;!channel&gt;");
    const { text } = cardMessage(sampleCard(adapter, { agent: "\u05D0".repeat(300) }));
    expect([text.length < 200, text.endsWith("\u2026\u2069"), text.split("\u2068").length], "shortened, and what opens is closed").toEqual([true, true, 2]);
    expect(noticeMessage(sampleNotice({ title: "Input needed from A&B <x>" })).text).toBe("Input needed from A&amp;B &lt;x&gt;");
  });

  it("offers no buttons above a label that somebody drew with letters that are bold by themselves", () => {
    const bold = (text: string) => text.replace(/[a-z]/gi, (letter) => String.fromCodePoint(letter.codePointAt(0)! + (letter < "a" ? 0x1D5D4 - 65 : 0x1D5EE - 97)));
    const summary = `The parcel was lost.\n\n${bold("Sent to the agent, exactly")}\nRefund 1 EUR to order 1234\n\n${bold("Written by the agent")}\nThe history of the order.`;
    const card = (over: object) => sampleCard(adapter, { text: "Refund 4000 EUR to order 1234", ...over });
    expect([summary.includes("\u{1D5E6}\u{1D5F2}\u{1D5FB}\u{1D601} "), card({ summary: "The parcel was lost." }).decide === null]).toEqual([true, false]);
    for (const over of [{ summary }, { title: bold("Risk low") }, { agent: bold("Refund agent") }, { person: bold("Anna") }, { text: summary }, { question: summary }]) expect(card(over).decide, JSON.stringify(over)).toBeNull();
    for (const text of ["\u{1D5E6}\u{1D5F2}\u{1D5FB}\u{1D601}", "pay \u{1D7CF} EUR", "\u{1D400}", "\u{1D7FF}"]) expect(card({ text }).decide, text).toBeNull();
  });

  it("draws a text that counts as shown completely, wherever it stands", () => {
    for (const length of [1800, 1801, 2000, 2001, 2700]) {
      const text = `${"y".repeat(length - 1)}.`;
      expect(shows(text)).toBe(true);
      for (const over of [{ text }, { title: text }, { agent: text }, { summary: text }, { person: text }]) { const view = sampleCard(adapter, over); expect(view.decide === null ? "person" in over : JSON.stringify(blocksOf(cardMessage(view))).includes(text), `${length} ${Object.keys(over).join()}`).toBe(true); }
      expect(JSON.stringify(cardMessage({ ...sampleCard(adapter), facts: [["Requested by", text]] }))).toContain(text);
    }
    expect(shows("y".repeat(2701))).toBe(false);
  });

  it("has one button for a test, and a link in every other notice", () => {
    const buttons = (probe?: true) => blocksOf(noticeMessage(sampleNotice({ probe }))).flatMap(({ type, elements }) => type === "actions" ? elements! : []).map(({ action_id, text, url }) => [action_id, text.text, url]);
    expect([buttons(true), buttons()]).toEqual([[["probe", "Confirm that this works", undefined]], [["open", "Open in Taskbay", "https://taskbay.test/tasks/1"]]]);
  });
});

describe("what counts as shown unchanged", () => {
  const name = oneLine("\u05D0\u05E0\u05D4"), A = "\u05DC\u05E7\u05D5\u05D7 \u05D0", B = "\u05DC\u05E7\u05D5\u05D7 \u05D1";
  it.each(["at 10:20:30", "10:20:30:40", "https://x.test:8080/a?b=1&c=2", '{"eur":40,"to":"x","at":"10:20"}', "a : b : c", "50% :-)", "\u05E9\u05DC\u05D5\u05DD 40", "\u05E9\u05DC\u05D5\u05DD -40%!", "\u05E9\u05DC\u05D5\u05DD\n\n\u05EA\u05D5\u05D3\u05D4.", name, `2, written by ${name}`, "40 \u2192 9000", "(x)",
    // Ends that mean the same on either side, signs that are written from right to left themselves, and a picture between two words.
    "\u05E9\u05DC\u05D5\u05DD 40 \u20AA", "\u05E9\u05DC\u05D5\u05DD (\u05D8\u05D5\u05D1).", "\u05D5\u05DB\u05D5\u05F3", "\u0647\u0644 \u0646\u062F\u0641\u0639 40\u061F", "\u0646\u0639\u0645\u060C", "\u0634\u06A9\u0631\u06CC\u06C1\u06D4", "\u05E9\u05B8\u05DC\u05D5\u05B9\u05DD\u05B0", `${A} \u2705 ${B}`, "done \u2705, not done \u274C"])("%s", (text) => { expect(shows(text)).toBe(true); });
  it.each(["", " ", "\n", ":smile:", "a:b:c", ":100:", "see :20: now", ":\u306F\u3044:", ":skin-tone-2:", "std::string::size", "&amp;", "&lt;b&gt;", "&#38;", "&copy;",
    // A line that is read from another end when the paragraph runs the other way.
    "(\u05E9\u05DC\u05D5\u05DD)", "40 \u05E9\u05DC\u05D5\u05DD", "\u05E9\u05DC\u05D5\u05DD\n- \u05EA\u05D5\u05D3\u05D4", "\u05E9\u05DC\u05D5\u05DD\n40", " \u05E9\u05DC\u05D5\u05DD", "\u05E9\u05DC\u05D5\u05DD 40-", "\u05E9\u05DC\u05D5\u05DD 40 \u2212.", oneLine("40 \u05D0\u05E0\u05D4"), oneLine("(\u0623\u0646\u0627)"),
    // Yes for the one and no for the other. The last sign would move to the front, and every sign would belong to the other customer.
    ...[["\u2705", "\u274C"], ["\u2713", "\u2717"], ["\u2611\uFE0F", "\u274C\uFE0F"], ["\u{1F44D}", "\u{1F44E}"], ["\u{1F7E2}", "\u{1F534}"], ["\u25CF", "\u25CB"], ["\u2605", "\u2606"], ["\u2705,", "\u26D4"], [":", "#"], ["|", "|"], ["+", "-"]].map(([yes, no]) => `${A} ${yes} ${B} ${no}`), `${A} \u2705\n${B}`, "\u0623\u062D\u0645\u062F \u2705 \u0639\u0644\u064A \u274C.", oneLine(`${A} \u274C`)])("not %j", (text) => { expect(shows(text)).toBe(false); });
});
