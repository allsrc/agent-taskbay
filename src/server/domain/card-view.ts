import type { AgentQuestion } from "../../shared/decision-types";
import { isolate } from "../../shared/isolate";
import { MARK_PILE } from "../../shared/mark-pile";
import { orderMayMislead } from "../../shared/reading-order";
import { sharesText, type ShareAction } from "./channel-model";
import type { DecisionOutcome, DecisionRequestRecord, DecisionRisk, ExecutionStatus, ProposedAction } from "./decision-model";
import type { JsonValue } from "./persistence-model";

/** Why a press did not count. */
export type ClickRefusal = "late" | "outdated" | "already_decided" | "expired" | "not_allowed" | "console_only" | "not_linked" | "unknown_card" | "channel_off" | "failed";
/** A label in our words and a text. The adapter draws them apart, so a text can never look like a label. */
export type Block = readonly [label: string, text: string];
type Blocks = readonly [Block, ...Block[]];
export interface CardFacts {
  /** The key and version of this card, for its whole life; `edition` is `wanted` of its row. */
  clickKey: string; revision: number; edition: number;
  /** The action of that revision. */
  request: DecisionRequestRecord; action: ProposedAction;
  agent: { name: string; shareAction: ShareAction };
  /** What the text of a person would answer now, as the approval page shows it. Null for a request of the agent, which is its question itself. */
  question: AgentQuestion | null;
  /** Why they may not decide, null if they may. It can name somebody. No person: the link ended, or they may not read the agent. */
  person: { why: string | null } | null;
  decided: { outcome: DecisionOutcome; by: string } | null; delivery: ExecutionStatus | null;
  /** What happened to the same question before. Nothing fills it yet. */
  askedBefore: string | null;
  /** Names, as on the approval page. Who opened the request, and who wrote this version. Null: the agent. */
  requestedBy: string | null; writtenBy: string | null;
  channel: { takesPresses: boolean; heard: boolean };
  /** Why the last press did not count. */
  reply: ClickRefusal | null;
}
/**
 * What a card says. Every text of it stands in a paragraph of its own, whose direction comes from the text, as with dir="auto", and never from the
 * page or the interface. In the wrong one "40 → 9000" is read as "9000 → 40", and a Hebrew line that starts with a bracket begins with another word.
 */
export interface CardView {
  clickKey: string; revision: number; edition: number; url: string;
  heading: string; agentName: string; title: string; expiresAt: Date | null;
  facts: readonly Block[];
  /** Why there are no buttons, or what became of it. It can name somebody, so an adapter draws and shortens it like a name. */
  note: string | null;
  /** All that is read before a decision, the whole exact action at the end, and with it the two buttons. There is no other way to draw a button. */
  decide: Blocks | null;
}

/**
 * Characters a person cannot see, that change the order or the look of others, or that have no look of their own: everything Unicode calls
 * "other" (controls, format characters, private use, what this release of Unicode does not know), every space but the plain one, what may be
 * ignored, and the rest that draws a blank by definition: a Braille pattern without dots, the place of an object, the blanks and the mirror
 * of hieroglyphs, a Khitan filler, a shorthand selector and a note without a head. Marks that join letters, as in Khmer, are normal text. Not
 * so a mark with nothing or a space before it, which is drawn outside its line or leaves it looking empty. A pile of marks is not either, nor is a
 * mark without a width on a digit, where it can look like a comma. Only the frame of a key belongs there.
 */
const HIDDEN = new RegExp(["[^\\P{C}\\n]|\\p{Zl}|\\p{Zp}|(?! )\\p{Zs}|\\p{Default_Ignorable_Code_Point}|[\\u2800\\uFFFC\\u{13440}-\\u{13442}\\u{16FE4}\\u{1BC9D}\\u{1D159}]",
  "(?<![^\\n\\p{Zs}])\\p{M}", MARK_PILE, "(?<=\\p{N})(?!\\u20E3)[\\p{Mn}\\p{Me}\\u{1D165}-\\u{1D172}]"].join("|"), "u");
/**
 * Every picture that Unicode recommends, with the selectors, joiners and tags inside it: a fixed list. One that is in color by itself may have the
 * selector for color all the same, as many people type it; a joined one that lacks a selector stays refused. Not a literal, because the compiler
 * aims at older browsers.
 */
const EMOJI = new RegExp("\\p{Emoji_Presentation}\\uFE0F|\\p{RGI_Emoji}", "gv");
/** The scripts of India and Sri Lanka, and the sign of each that takes the vowel from a letter. */
const INDIC = ["Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala"].map((script) => `\\p{Script=${script}}`).join("");
const VIRAMA = "[\\u094D\\u09CD\\u0A4D\\u0ACD\\u0B4D\\u0BCD\\u0C4D\\u0CCD\\u0D4D\\u0DCA]";
/** What else HIDDEN refuses and normal text needs, each only in its place. */
const NORMAL = new RegExp([
  // A line end of Windows.
  "\\r(?=\\n)",
  // Between two letters of Arabic script, as in Persian. After a letter that never joins the next one it changes nothing that can be seen. That is accepted, because Persian is written so.
  "(?<=(?=\\p{L})\\p{Script=Arabic}\\p{M}{0,4})\\u200C(?=(?=[\\p{L}\\p{M}])\\p{Script=Arabic})",
  // Directly after the sign that takes the vowel, and U+200D directly before it too. Even there a joiner does not change the shape of every letter.
  `(?<=(?=\\p{L})[${INDIC}]\\p{M}{0,3}${VIRAMA})(?:\\u200D|\\u200C(?=(?=[\\p{L}\\p{M}])[${INDIC}]))`, `(?<=(?=\\p{L})[${INDIC}]\\p{M}{0,4})\\u200D(?=${VIRAMA})`,
  // Between the letter A and the vowel sign candra E, as in the Marathi word for an app. There too it changes what is drawn.
  "(?<=\\u0905)\\u200D(?=\\u0945)"].join("|"), "gu");
/** Blank like a space: in amounts in French and German, in dates and times in many languages, and in Japanese. */
const SPACE = /[\u00A0\u2009\u202F\u3000]/g;
/** Chat apps may fold these. A line that holds only spaces looks empty. */
const LAYOUT = / {2}|\n *\n *\n/;
/** The letters and digits that Unicode has for formulas: bold, italic and others by themselves. With them anybody could draw a label that looks like ours. */
const STYLED = /[\u{1D400}-\u{1D7FF}]/u;
const clear = (text: string) => { const seen = text.replace(EMOJI, "x").replace(NORMAL, "").replace(SPACE, " "); return !HIDDEN.test(seen) && !LAYOUT.test(seen) && !STYLED.test(seen); };
const NAMED = new RegExp(`(${EMOJI.source}|${NORMAL.source}|${SPACE.source})|${HIDDEN.source}`, "gv");
function named(text: string): string {
  const next = text.replace(/\r?\n/g, " ").replace(NAMED, (found, normal?: string) => normal ?? `[U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
  // A joiner that was in its place may have lost it, when a hidden mark before it got its name.
  return next === text ? text : named(next);
}
/** Whether it would turn our words and numbers around if it stood among them. */
const turns = (line: string) => isolate(line) !== line;
const CHARACTERS = new Intl.Segmenter("en", { granularity: "grapheme" });
/** As many whole characters as there is room for, counted the way a person sees them. A joiner at the end joins nothing. */
const start = (line: string, room: number) => line.slice(0, CHARACTERS.segment(line).containing(Math.max(0, room))?.index).replace(/\u200C$/, "");
/**
 * One line of somebody else's text for a place where nobody decides, and where it may stand beside words of ours: hidden characters are named
 * instead of drawn, and a text that is written from right to left is kept apart between U+2068 and U+2069, so that it cannot turn our words
 * and numbers around. It changes nothing in what it made itself, alone or among words of ours. With `max` the result is never longer than
 * that, ends with "…" if something is missing, and closes what it opened. This is the only way to shorten such a text.
 */
export function oneLine(text: string, max = Infinity): string {
  // Every second part looks like one that it kept apart before.
  let parts = text.split(/(\u2068[^\u2068\u2069]*\u2069)/).map((part, index) => index % 2 ? part : named(part));
  if (!parts.every((part, index) => index % 2 ? isolate(named(part.slice(1, -1))) === part : !turns(part))) { const line = named(text); parts = turns(line) ? ["", isolate(line)] : [line]; }
  const whole = parts.join("");
  if (whole.length <= max) return whole;
  let short = "";
  for (const [index, part] of parts.entries()) {
    const room = max - 1 - short.length;
    if (part.length > room) return short + isolate(`${index % 2 ? start(part.slice(1, -1), room - 2) : start(part, room)}…`);
    short += part;
  }
  return short;
}
/** A number that JavaScript may have rounded: the agent could mean another one. */
const unsafe = (value: JsonValue): boolean => typeof value === "number" ? Number.isInteger(value) && !Number.isSafeInteger(value)
  : Array.isArray(value) ? value.some(unsafe) : value !== null && typeof value === "object" && Object.values(value).some(unsafe);

/** The whole action as text a person can check, or null when only Taskbay can show it. A new kind of action has no text until somebody writes it here. */
export function exactAction(action: ProposedAction): Blocks | null {
  if (action.kind !== "send_message") return null;
  const blocks: Blocks | null = !action.data ? [["Sent to the agent, exactly", action.text]] : unsafe(action.data) ? null
    : [["Sent to the agent, exactly", action.text], ["Data sent with it", JSON.stringify(action.data)]];
  return blocks?.every(([, text]) => clear(text)) ? blocks : null;
}

/** Everything that is read before a decision, or null when only Taskbay can show it. */
function toRead({ request, action, question }: Pick<CardFacts, "request" | "action" | "question">): Blocks | null {
  const exact = exactAction(action), asks = question?.waiting ? question.text : undefined;
  // The agent waits, and its words are not all that it asks: there are none, or data, a file or a form came with them.
  if (!exact || asks === null || question?.waiting && (question.more || question.form)) return null;
  const answer: Blocks = asks === undefined ? exact : [["The agent asks now", asks], ...exact];
  const all: Blocks = request.summary ? [[request.requesterUserId ? "Written by the person who asks" : "Written by the agent", request.summary], ...answer] : answer;
  return all.every(([, text]) => clear(text)) ? all : null;
}

const RISK_TEXT: Record<DecisionRisk, string> = { low: "low", medium: "medium", high: "high", unstated: "not stated" };
const ELSEWHERE = "Decide this in Agent Taskbay.";
const NOT_SHOWN = "This cannot be shown in full here. Decide it in Agent Taskbay.";
const OTHER_QUESTION = "The agent asks something else now than what this text was written for. Open Agent Taskbay to read its question.";
/** What nobody may decide in a chat. Asked when a card is drawn, and again by `decide` under the request lock. */
export function chatRefusal({ request, action, agent, question }: Pick<CardFacts, "request" | "action" | "agent" | "question">): string | null {
  if (!sharesText(agent.shareAction)) return "Open Agent Taskbay to read the action and decide.";
  if (request.risk !== "low" && request.risk !== "medium" && !(request.risk === "unstated" && agent.shareAction === "unstated"))
    return request.risk === "high" ? "High risk: decide this in Agent Taskbay." : "Risk not stated: decide this in Agent Taskbay.";
  // Rejecting is always possible, whatever the stored policy says.
  if (!request.policy.allowedOutcomes.includes("approve")) return ELSEWHERE;
  // Approved as it is, such a text is not sent. Answering the question of now takes an edit, or another version.
  if (question?.other) return OTHER_QUESTION;
  const all = toRead({ request, action, question });
  return all && [request.title, agent.name].every((text) => clear(text) && !text.includes("\n"))
    // A mark in one text turns the numbers in the next around, so what is read together is asked together.
    && !orderMayMislead(request.title, ...all.map(([, text]) => text)) && !orderMayMislead(agent.name) ? null : NOT_SHOWN;
}

const HEADING: Record<DecisionRequestRecord["status"], string> = { pending: "Approval needed", approved: "Approved", rejected: "Rejected", expired: "Expired", superseded: "No longer needed", changes_requested: "Sent back for changes" };
/** Only these need a sentence. For every other refusal the card, read again, already says why. */
const REPLY: Partial<Record<ClickRefusal, string>> = { late: "Taskbay could not record this in time. Nothing was decided. Please decide again.", failed: "Something went wrong and nothing was decided. Open Agent Taskbay." };

/** What one card says now. `shows` is the platform's word that a text fits and is shown unchanged; without it, for any text of the card, there are no buttons. */
export function cardView(facts: CardFacts, options: { shows(text: string): boolean; origin: string; now: Date }): CardView {
  const { request, person, agent } = facts;
  const base = { clickKey: facts.clickKey, revision: facts.revision, edition: facts.edition, url: `${options.origin}/approvals/${request.id}`, agentName: "", title: "", expiresAt: null, facts: [], decide: null };
  // Nothing about the request is left for somebody who may no longer read it.
  if (!person) return { ...base, heading: "Approval", note: "This is no longer shown here. Open Agent Taskbay." };
  // Without the switch it says which agent asks, and nothing about the people or the request.
  const shares = sharesText(agent.shareAction), named = { ...base, agentName: oneLine(agent.name), title: shares ? oneLine(request.title) : "" };
  const version = (number: number, by: string | null = null): Block => ["Version", shares && by ? `${number}, written by ${oneLine(by)}` : String(number)];
  if (request.status !== "pending" || options.now >= request.expiresAt) return { ...named, facts: [...(shares && facts.decided ? [["By", oneLine(facts.decided.by)] as const] : []), version(request.currentRevision)],
    heading: request.status === "pending" ? HEADING.expired : facts.decided?.outcome === "edit" ? "Edited and approved" : HEADING[request.status],
    note: facts.delivery === "failed" || facts.delivery === "uncertain" ? "The agent may not have received this. Open Agent Taskbay." : null };
  if (facts.revision !== request.currentRevision) return { ...named, heading: "Replaced by a newer version", note: "Read the new version before you decide." };
  const open = { ...named, heading: facts.revision > 1 ? "Approval needed (revised)" : HEADING.pending, expiresAt: request.expiresAt,
    facts: [["Risk", RISK_TEXT[request.risk]] as const, ...(shares ? [["Requested by", oneLine(facts.requestedBy ?? "the agent")] as const] : []), version(facts.revision, facts.revision > 1 ? facts.writtenBy : null),
      ...(shares && facts.askedBefore ? [["Asked before", oneLine(facts.askedBefore)] as const] : [])] };
  const all = toRead(facts);
  const why = (person.why === null ? null : oneLine(person.why)) ?? (!facts.channel.takesPresses || !facts.channel.heard ? ELSEWHERE : null) ?? chatRefusal(facts)
    ?? (all && [agent.name, request.title, ...[...open.facts, ...all].map(([, text]) => text)].every((text) => !STYLED.test(text) && options.shows(text)) ? null : NOT_SHOWN);
  return { ...open, note: (facts.reply && REPLY[facts.reply]) ?? why, decide: why === null ? all : null };
}
