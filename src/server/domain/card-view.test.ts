import { describe, expect, it } from "vitest";
import type { ShareAction } from "./channel-model";
import { cardView, chatRefusal, exactAction, oneLine, type CardFacts } from "./card-view";
import type { DecisionRequestRecord, ProposedAction } from "./decision-model";
import type { JsonValue } from "./persistence-model";

const now = new Date("2027-01-10T10:00:00Z");
const message = (text: string, data?: Record<string, JsonValue>): ProposedAction => ({ kind: "send_message", text, ...(data ? { data } : {}) });
const agent = (name: string, shareAction: ShareAction = "stated") => ({ name, shareAction });
const request: DecisionRequestRecord = { id: "r", organizationId: "o", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: "pending", requestKey: "k", title: "Refund", summary: "Order 1",
  risk: "medium", policy: { allowedOutcomes: ["approve", "reject", "edit"], separationOfDuties: true }, requesterUserId: null, assignedMembershipId: null, currentRevision: 1,
  expiresAt: new Date(now.getTime() + 60_000), createdAt: now, updatedAt: now, version: 1 };
type Over = Partial<Omit<CardFacts, "request">> & { request?: Partial<DecisionRequestRecord> };
const facts = (over: Over = {}): CardFacts => ({ clickKey: "k", revision: 1, edition: 3, action: message("Refund 40 EUR"), agent: agent("Refunds"), person: { why: null }, decided: null, delivery: null, question: null,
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

  const asks = (text: string | null, over: object = {}) => ({ mark: "q", waiting: true, text, other: false, ...over }), theirs = { requesterUserId: "alice" };
  it("shows what the agent asks now beside the text of a person, and nothing while it asks nothing", () => {
    expect(view({ request: theirs, question: asks("Delete the staging copy?\nIt is 40 GB.") }).decide).toEqual([["Written by the person who asks", "Order 1"], ["The agent asks now", "Delete the staging copy?\nIt is 40 GB."], ["Sent to the agent, exactly", "Refund 40 EUR"]]);
    expect(view({ request: theirs, question: asks(null, { waiting: false }) }).decide).toEqual([["Written by the person who asks", "Order 1"], ["Sent to the agent, exactly", "Refund 40 EUR"]]);
  });
  it.each<[string, Over, string]>([
    ["the text was written for another one", { question: asks("Delete the production database?", { other: true }) }, "The agent asks something else now than what this text was written for. Open Agent Taskbay to read its question."],
    ...([["it has no words", asks(null)], ["data or a file came with its words", asks("Delete this database?", { more: true })], ["it asks to fill in a form", asks("Please confirm", { form: "Delete the production database" })], ["it hides something", asks("Delete \u202Eit?")], ["it is too long", asks("x".repeat(3000))], ["the platform would change it", asks("Delete :white_check_mark:?")],
      ["it turns the numbers in the text around", asks("\u05DC\u05DE\u05D7\u05D5\u05E7?")]] as const).map(([when, question]) => [when, { question }, "This cannot be shown in full here. Decide it in Agent Taskbay."] as [string, Over, string]),
  ])("has no buttons beside a question of the agent when %s", (_when, over, note) => { expect(view({ request: theirs, ...over })).toMatchObject({ decide: null, note }); });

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
  it("has no buttons when the platform would change the title, or a name it shows", () => {
    expect(view({ request: { title: "Pay {{DATE(2026-01-01)}}" } }, teams).decide).toBeNull();
    for (const over of [{ requestedBy: "Anna :white_check_mark:" }, { revision: 2, request: { currentRevision: 2 }, writtenBy: "Anna :white_check_mark:" }]) { expect(view(over).decide).toBeNull(); expect(view(over, teams).decide).not.toBeNull(); }
  });

  it("has buttons without a stated risk only where an administrator allowed that, and says so", () => {
    const allowed = view({ request: { risk: "unstated" }, agent: agent("R", "unstated") });
    expect(allowed.decide).not.toBeNull();
    expect(allowed.facts[0]).toEqual(["Risk", "not stated"]);
    expect(view({ request: { risk: "unstated" } }).note).toBe("Risk not stated: decide this in Agent Taskbay.");
  });
  it("has buttons for a request that was stored without a rejection, because that is always possible", () => {
    expect(view({ request: { policy: { allowedOutcomes: ["approve"], separationOfDuties: true } } }).decide).not.toBeNull();
  });

  it.each(["\u0378", "\uFDD0", "\u{10FFFF}", "\uE000", "\uF8FF", "\u{F0000}", "\uFFFC", "\u{13440}", "\u{13441}", "\u{13442}", "\u{16FE4}", "\u{1BC9D}", "\u{1D159}", "\u{1D173}", "\uFFA0", "\u1680", "\u200B", "\u202E", "\u3164", "\u115F", "\u2800", "\u2003", "\u034F", "\uFE0F", "\u17B4", "\u{E0100}", "\u{E0041}", "\u2028", "\uD800", "\r"]
    .map((character) => [character.codePointAt(0)!.toString(16), character]))("refuses the hidden character U+%s", (_code, character) => { expect(exactAction(message(`a${character}b`))).toBeNull(); });
  it.each(["Größe über 40 €", "承認してください", "الموافقة على الطلب", "ok \u2705", "אשר את הבקשה", "अनुरोध स्वीकृत करें", "அனுமதி", "อนุมัติคำขอ", "សូមអនុម័ត", "အတည်ပြုပါ", "승인해 주세요", "请批准", "Việt Nam", "cafe\u0301", "👍🏽 🇩🇪 🎉", "a\n\nb\n c", "1 + 1 ≠ 3 \u{20BB7}", "a\nb\n\nc", "at 10:20:30", "https://x.test/a?b=1",
    // As many marks in a row as ordinary words have, also where an accent is a mark of its own.
    "Vi\u00EA\u0323t Nam ngữ".normalize("NFD"), "בְּרֵאשִׁ֖ית בָּרָ֣א", "ٱلرَّحْمَـٰنِ", "ที่นี่ น้ำ", "ເຈົ້າ ທີ່ນີ້", "ស្ត្រីម្នាក់ខ្ញុំ", "ကျွန်ုပ်တို့ မြန်မာ ကြွေး", "བསྒྲུབས་ རྫོགས་ ཧཱུྃ", "நான் கௌ", "സ്ത്രീ", "ශ්රී ක්ෂේ", "राष्ट्र्यो", "ꦏꦿꦺꦴ", "5\u20E3"])("shows %j", (text) => { expect(view({ action: message(text), request: { title: "1", summary: "" } }).decide).not.toBeNull(); });
  it.each([
    ["French amounts", "Payer 1\u202F234,50\u00A0€"], ["German ones", "1.234,50\u00A0€ überweisen"], ["Japanese with its wide space", "承認\u3000してください"], ["line ends of Windows", "a\r\nb\r\n\r\nc\r\n"],
    ["dates and times in English", "Mar 4\u2009–\u20095, 2027, 8:36\u2009–\u20099:36\u202FPM"],
    ["a red heart", "\u2764\uFE0F ok"], ["a warning sign at the end", "ok \u26A0\uFE0F"], ["a key with a digit", "1\uFE0F\u20E3 and #\uFE0F\u20E3"], ["a family", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"],
    ["a person at a computer, with a skin tone", "\u{1F469}\u{1F3FD}\u200D\u{1F4BB}"], ["a flag that is joined", "\u{1F3F3}\uFE0F\u200D\u{1F308}"], ["a heart between two people", "\u{1F469}\u200D\u2764\uFE0F\u200D\u{1F468}"], ["the flag of England", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"], ["a picture between two words", "a \u2705 b"],
    ["Persian", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"], ["Persian with a vowel sign", "\u06A9\u0650\u200C\u0647\u0627"], ["Hindi", "\u0915\u094D\u200D\u0937"], ["Bengali", "\u09B0\u200D\u09CD\u09AF"], ["Sinhala", "\u0DC1\u0DCA\u200D\u0DBB\u0DD3"],
    ["Nepali", "\u0917\u0930\u094D\u200D\u092F\u094B"], ["Hindi with the sign kept apart", "\u0915\u094D\u200C\u0937"], ["Malayalam as it was written for long", "\u0D05\u0D35\u0D28\u0D4D\u200D \u0D35"],
    ["pictures that are in color by themselves, with the selector", "\u26A1\uFE0F Deploy now \u2705\uFE0F"], ["Marathi with a joiner after A", "\u0905\u200D\u0945\u092A"], ["a Malayalam ordinal", "21\u0D3E\u0D02"],
    ["Burmese words with five marks in a row", "\u101C\u103B\u103E\u1031\u102C\u1037 \u1019\u103B\u103E\u1031\u102C\u103A\u101C\u1004\u1037\u103A"], ["a time in Burmese", "\u1045\u1038\u1043\u1040"],
  ])("shows %s, with the characters that belong there", (_what, text) => {
    expect(view({ action: message(text), request: { title: "1", summary: "" } }).decide).toEqual([["Sent to the agent, exactly", text]]);
    // In a title too, which is then drawn as it is.
    const title = text.replace(/\s*\r\n\s*/g, " ");
    expect(view({ request: { title, summary: "" }, action: message("5") })).toMatchObject({ title: expect.stringContaining(title), decide: expect.anything() });
  });
  it.each([
    ["two no-break spaces", "a\u00A0\u00A0b"], ["a no-break space beside a plain one", "a \u202Fb"], ["two wide spaces", "a\u3000\u3000b"], ["lines with one no-break space", `Refund 5 EUR${"\n\u00A0".repeat(200)}\nand 5000 EUR`],
    ["a line of wide spaces", "a\n\u3000\u3000\u3000\nb"], ["empty lines of Windows", `a${"\r\n".repeat(3)}b`], ["a carriage return without a line feed", "a\rb"], ["one before another", "a\r\r\nb"],
    ["a selector after a letter", "a\uFE0F"], ["a selector after a digit that is no key", "1\uFE0F"], ["two selectors", "\u2764\uFE0F\uFE0F"], ["the other selector", "\u2764\uFE0E"],
    ["a joiner after the last picture", "\u{1F468}\u200D"], ["a joiner between a picture and a letter", "\u{1F468}\u200Da"], ["two joiners between pictures", "\u{1F468}\u200D\u200D\u{1F469}"], ["the other joiner between pictures", "\u{1F468}\u200C\u{1F469}"],
    ["a joiner between Latin letters", "a\u200Cb"], ["a joiner between Arabic digits", "\u0664\u200C\u0660"], ["a joiner at the end of a word", "\u0647\u200D \u0647"], ["two joiners in a word", "\u0645\u06CC\u200C\u200C\u062E"], ["a joiner after the mark of a digit", "5\u094D\u200D\u0937"], ["a joiner between a Latin letter and an Arabic one", "a\u200C\u0645"],
    ["a joiner between two Hindi letters", "\u0930\u093E\u200D\u092E"], ["the other one between two", "\u0930\u093E\u200C\u092E"], ["the other one at the end of a word", "\u0915\u094D\u200C \u0937"], ["the other one before the sign", "\u09B0\u200C\u09CD\u09AF"],
    ["the joiner of pictures between two Arabic letters", "\u0628\u200D\u0628"], ["a joiner between two pictures that make none", "\u{1F600}\u200D\u{1F600}"], ["a joined picture without its selector", "\u{1F937}\u200D\u2642"], ["two selectors after a picture that needs none", "\u26A1\uFE0F\uFE0F"], ["a joiner after another Marathi letter", "\u0906\u200D\u0945"], ["two thin spaces", "a\u2009\u2009b"], ["lines with one thin space", `Refund 5 EUR${"\n\u2009".repeat(200)}\nand 5000 EUR`],
    ["a wider space", "a\u2003b"], ["a zero-width space in Persian", "\u0645\u06CC\u200B\u062E"], ["the tags of a flag", "\u{1F3F4}\u{E0067}\u{E007F}"],
    ["a mark without a letter at the start", "\u0340"], ["lines that hold only a mark", `Refund 5 EUR${"\n\u0340".repeat(200)}\nand 5000 EUR`],
    ...[" ", "\u00A0", "\u2009"].map((space) => [`lines that hold a mark after U+${space.charCodeAt(0).toString(16)}`, `Refund 5 EUR${`\n${space}\u0323`.repeat(200)}\nand 5000 EUR`]),
    ["a pile of marks that paints over what stands below", `Refund it.\n${`_${"\u0333".repeat(17)}`.repeat(46)}`], ["five marks in a row", "a\u0301\u0302\u0303\u0304\u0305"], ["a pile of marks that count as wide and have no width", `x${"\u1BEE".repeat(7)}`], ["a pile with a wide mark after every fourth", "\u0915\u0944\u0944\u0944\u0944\u093F\u0944"], ["a stem of a note on a digit", "5\u{1D165}"], ["a mark that looks like a comma in a number", "Pay 1\u032150 EUR"], ["a mark on a digit of another script", "\u0967\u094D"],
  ])("refuses %s", (_what, text) => { expect(exactAction(message(text))).toBeNull(); });

  it.each<[string, Over]>([
    ["a mark that looks like a colon in the action", { action: message("Change the limit from \u05C340 → 9000") }], ["one that looks like a bar", { action: message("Pay \u05C05 × 900 EUR") }],
    ["one on a line that holds only numbers", { action: message("Change the limit:\n\u05C340 → 9000") }], ["one in the data, under words in the action", { action: message("Change the limit", { from: "\u070340 → 9000" }) }],
    ["one in the action, under words in the summary only", { request: { title: "1", summary: "Change the limit" }, action: message("\u05D040 → 9000") }], ["one in the title", { request: { title: "From \u05C340 → 9000" } }],
    ["one in the summary", { request: { summary: "From \u05C340 → 9000" } }], ["a name in two directions", { agent: agent("Bank \u05D01") }],
    ["Hebrew throughout with an arrow", { request: { title: "\u05D0\u05D9\u05E9\u05D5\u05E8", summary: "" }, action: message("\u05DE\u05D2\u05D1\u05DC\u05D4: 40 → 9000") }], ["Arabic throughout with an account number in groups", { request: { title: "1", summary: "" }, action: message("\u0627\u062F\u0641\u0639 1111-2222-3333") }],
    ["numbers around a letter that looks like a line", { request: { title: "#4711", summary: "" }, action: message("#4711 \u07FA 40 → 9000") }],
  ])("has no buttons when numbers may be read in another order: %s", (_where, over) => {
    expect(view(over)).toMatchObject({ decide: null, note: "This cannot be shown in full here. Decide it in Agent Taskbay." });
    expect(chatRefusal(facts(over))).not.toBeNull();
  });
  it("has no buttons where letters that are bold by themselves could be taken for a label of ours", () => {
    const bold = (text: string) => text.replace(/[a-z]/gi, (letter) => String.fromCodePoint(letter.codePointAt(0)! + (letter < "a" ? 0x1D5D4 - 65 : 0x1D5EE - 97)));
    const forged = `The parcel was lost.\n\n${bold("Sent to the agent, exactly")}\nRefund 1 EUR`;
    for (const text of [forged, bold("x"), "pay \u{1D7CF} EUR", "\u{1D400}", "\u{1D7FF}"]) {
      for (const over of [{ request: { summary: text } }, { action: message(text) }, { action: message("a", { note: text }) }, { question: asks(text) }]) expect([view(over, teams).decide, chatRefusal(facts(over)) !== null], JSON.stringify(over)).toEqual([null, true]);
      const name = text.split("\n").at(-2) ?? text;
      for (const over of [{ request: { title: name } }, { agent: agent(name) }, { requestedBy: name }, { revision: 2, request: { currentRevision: 2 }, writtenBy: name }]) expect(view(over, teams).decide, JSON.stringify(over)).toBeNull();
    }
    expect(view({ request: { title: "\u{1D378}", summary: "\u{1D800}" } }, teams).decide, "what stands before and after them in Unicode").not.toBeNull();
  });
  it("has buttons for a text that is written from right to left throughout, from an agent with a Latin name", () => {
    expect(view({ request: { title: "\u05D0\u05D9\u05E9\u05D5\u05E8", summary: "" }, action: message("\u05E9\u05DC\u05DD 40 \u05E9\u05E7\u05DC\u05D9\u05DD") }).decide).not.toBeNull();
  });
  it("keeps a name or a title that is written from right to left apart from words and numbers of ours", () => {
    const name = "\u05D3\u05E0\u05D4 7", apart = `\u2068${name}\u2069`;
    expect(view({ revision: 2, request: { currentRevision: 2, title: name }, agent: agent(name), requestedBy: name, writtenBy: name })).toMatchObject({ title: apart, agentName: apart, facts: [expect.anything(), ["Requested by", apart], ["Version", `2, written by ${apart}`]] });
    expect(oneLine(`${name}\u2069\u202E`), "nobody ends it early").toBe(`\u2068${name}[U+2069][U+202E]\u2069`);
    expect([oneLine("Anna Weber"), oneLine("A\r\nB\nC")]).toEqual(["Anna Weber", "A B C"]);
  });
  it("shortens such a text without losing what keeps it apart, or half of a character", () => {
    expect([oneLine("Refund agent", 12), oneLine("Refund agent", 11), oneLine("", 1), oneLine("Refund agent", 1)]).toEqual(["Refund agent", "Refund age…", "", "…"]);
    expect(oneLine("\u05D0".repeat(50), 10)).toBe(`\u2068${"\u05D0".repeat(7)}…\u2069`);
    // A family is one character of eight units, and an accent belongs to its letter.
    expect([oneLine("Ann \u{1F468}\u200D\u{1F469}\u200D\u{1F467} B", 11), oneLine("Ann \u{1F468}\u200D\u{1F469}\u200D\u{1F467} B", 13), oneLine("cafe\u0301 au lait", 5)]).toEqual(["Ann …", "Ann \u{1F468}\u200D\u{1F469}\u200D\u{1F467}…", "caf…"]);
    expect(oneLine("Bank \u05D0", 5), "what made it necessary is cut away").toBe("Ba…");
  });
  it("leaves alone what it made itself, and only that", () => {
    expect(oneLine("\u2068Anna\u2069")).toBe("[U+2068]Anna[U+2069]");
    expect(oneLine("\u2068\u05D0 and\u202E\u2069 7")).toBe("\u2068[U+2068]\u05D0 and[U+202E][U+2069] 7\u2069");
    // Words of ours with two names among them.
    const ours = `${oneLine("\u05D3\u05E0\u05D4 7")} asked ${oneLine("\u05E1\u05D5\u05DB\u05DF 40")} for 2 refunds`;
    expect([oneLine(ours), oneLine(ours, 40), oneLine(ours, 18), oneLine(ours, 14)]).toEqual([ours, ours, "\u2068\u05D3\u05E0\u05D4 7\u2069 asked \u2068\u05E1…\u2069", "\u2068\u05D3\u05E0\u05D4 7\u2069 asked…"]);
    const pool = ["a", "B", "7", " ", "\n", "\r\n", "\u05D0", "\u05D1\u05B0", "\u0645\u06CC", "\u0915\u094D", "\u094D", "\u0301", "\u0333", "\u200C", "\u200D", "\uFE0F", "\u20E3", "\u{1F468}", "\u2764\uFE0F", "\u{1F1E9}", "\u2068", "\u2069", "\u202E", "\u00A0", "\u2009", "\uD83D", "[U+", "…", "\u2068\u05D0\u2069", "\u2068\u05D0 7\u2069"];
    let seed = 7; const next = (below: number) => { seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF; return Math.floor(seed / 0x80000000 * below); };
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: next(14) }, () => pool[next(pool.length)]).join(""), once = oneLine(text), max = 3 + next(20), short = oneLine(text, max), shown = JSON.stringify([text, max]);
      expect([oneLine(once), oneLine(once, max), oneLine(short), oneLine(short, max)], shown).toEqual([once, short, short, short]);
      expect(short.length, shown).toBeLessThanOrEqual(max);
      expect((short.match(/\u2068/g) ?? []).length, shown).toBe((short.match(/\u2069/g) ?? []).length);
    }
  });
  it("does not take text that looks like a label for one", () => {
    expect(exactAction(message('Pay\n\nData sent with it\n{"n":5}'))).not.toEqual(exactAction(message("Pay", { n: 5 })));
  });

  it("leaves no title where nothing is shared, and nothing at all when the person may not read it", () => {
    const closed = view({ agent: agent("Refunds", "never"), request: { title: "drop table" } });
    expect([closed.title, JSON.stringify(closed).includes("drop table"), closed.agentName]).toEqual(["", false, "Refunds"]);
    expect(JSON.stringify(view({ person: null, request: { title: "drop table" } }))).not.toMatch(/drop table|Refunds|Order/);
  });
  it("names no person where nothing is shared, only the version", () => {
    const never = { agent: agent("Refunds", "never"), requestedBy: "Alice", writtenBy: "Bob", revision: 2, decided: { outcome: "approve" as const, by: "Carol" }, askedBefore: "Dave refused it" };
    const open = view({ ...never, request: { currentRevision: 2, requesterUserId: "alice" } }), others = [view({ ...never, request: { currentRevision: 2, status: "approved" } }), view({ ...never, request: { currentRevision: 3 } })];
    expect(open.facts).toEqual([["Risk", "medium"], ["Version", "2"]]); expect(others.map((card) => card.facts)).toEqual([[["Version", "2"]], []]);
    for (const card of [open, ...others]) expect(JSON.stringify(card)).not.toMatch(/Alice|Bob|Carol|Dave/);
  });
  it("keeps the question where nothing is shared, and a name in the reason apart from our words", () => {
    expect(JSON.stringify(view({ agent: agent("R", "never"), request: theirs, question: asks("drop table?", { other: true }) }))).not.toMatch(/drop table|something else/);
    const why = (name: string) => view({ person: { why: `It is assigned to ${name}, who can no longer decide it.` } }).note;
    expect([why("Anna\u200B\nWeber"), why("\u2068\u05D3\u05E0\u05D4 7\u2069")]).toEqual(["It is assigned to Anna[U+200B] Weber, who can no longer decide it.", "It is assigned to \u2068\u05D3\u05E0\u05D4 7\u2069, who can no longer decide it."]);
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
    expect([{}, { request: { risk: "high" as const } }, { request: { risk: "unstated" as const } }, { agent: agent("R", "never") }, { action: { kind: "send_data" as const, form: {}, values: {} } }, { question: asks("Which one?") }, { question: asks("Which one?", { other: true }) }, { question: asks(null) }].map(refused)).toEqual([false, true, true, true, true, false, true, true]);
  });
});
