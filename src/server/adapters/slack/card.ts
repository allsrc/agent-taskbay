import { oneLine, type Block, type CardView } from "../../domain/card-view";
import { orderMayMislead } from "../../../shared/reading-order";
import type { Notice } from "../../application/ports/channels";

/**
 * What the limits of Slack leave for a text of somebody else, in UTF-16 units: nobody has seen how Slack counts a character that takes two.
 * 3,000 in a section, 2,000 in a field of one, 150 in a header.
 */
const SECTION = 2700, FIELD = 1800, HEADER = 135;
export const MAX_REASON = 1000;
export const REASON = "reason";
/** The names of the buttons. `open` only follows a link, but Slack sends a request for it all the same. */
export type ActionId = "approve" | "reject" | "open" | "probe";

const plain = (text: string) => ({ type: "plain_text" as const, text: text.trim() ? text : "(empty)", emoji: false });
/** `&`, `<` and `>` are the only characters that mean something to Slack in a text with formatting and are not just a look. */
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Our own words, in bold. Somebody else's text is never in a text with formatting, and `shows` refuses letters that are bold without any. */
const label = (text: string) => ({ type: "mrkdwn" as const, text: `*${escaped(text)}*`, verbatim: true });
/** Always in full: otherwise Slack may hide the end of a long text behind "See more", above two buttons that are about all of it. */
const section = (text: ReturnType<typeof plain | typeof label>) => ({ type: "section", text, expand: true });
const line = (text: string) => section(plain(oneLine(text, SECTION)));
/** The label and the text stand in blocks of their own, so each text is a paragraph of its own. */
const under = ([name, text]: Block): object[] => [section(label(name)), section(plain(text))];
const fact = ([name, value]: Block): object[] => value.length > FIELD ? under([name, oneLine(value, SECTION)]) : [{ type: "section", fields: [label(name), plain(value)], expand: true }];

const button = (id: ActionId, text: string, more: { value?: string; url?: string; style?: "primary" | "danger" } = {}) => ({ type: "button", action_id: id, text: plain(text), ...more });
const open = (url: string) => button("open", "Open in Taskbay", { url });
/** In the time zone and the words of whoever reads it. What stands behind the line is for an app that cannot do that. */
const expires = (at: Date) => ({ type: "context", elements: [{ type: "mrkdwn", text: `Expires <!date^${Math.floor(at.getTime() / 1000)}^{date_short_pretty} at {time}|${at.toISOString().slice(0, 16).replace("T", " ")} UTC>` }] });

/** `text` is the line for a lock screen and a screen reader. It is parsed for formatting, unlike the blocks. */
export interface Message { text: string; blocks: object[] }

export function cardMessage(view: CardView): Message {
  const value = `v1.${view.clickKey}.${view.revision}`;
  const blocks: object[] = [
    { type: "header", text: plain(view.heading) },
    ...(view.note ? [section(plain(view.note))] : []),
    ...[view.agentName, view.title].filter(Boolean).map(line),
    ...view.facts.flatMap(fact),
    ...(view.expiresAt ? [expires(view.expiresAt)] : []),
    ...(view.decide ? [...view.decide.flatMap(under),
      { type: "input", optional: true, label: plain("Reason, if you reject"), element: { type: "plain_text_input", action_id: REASON, multiline: true, max_length: MAX_REASON } }] : []),
    { type: "actions", elements: [...(view.decide ? [button("approve", "Approve", { value, style: "primary" }), button("reject", "Reject", { value, style: "danger" })] : []), open(view.url)] },
  ];
  // A changed message needs new names for its blocks, or an app may keep what it drew before, and what somebody typed there.
  return { text: escaped([view.heading, oneLine(view.agentName, HEADER)].filter(Boolean).join(": ")), blocks: blocks.map((block, index) => ({ ...block, block_id: `v${view.edition}.${index}` })) };
}

export function noticeMessage({ title, detail, facts, url, probe }: Notice): Message {
  const heading = plain(oneLine(title, HEADER));
  return { text: escaped(heading.text), blocks: [
    { type: "header", text: heading },
    ...(detail ? [line(detail)] : []),
    ...facts.flatMap(fact),
    { type: "actions", elements: [probe ? button("probe", "Confirm that this works", { style: "primary" }) : open(url)] },
  ] };
}

/**
 * What nobody has seen yet: that Slack draws `:name:`, `&amp;` and the like in a plain text as they are, and not as a picture or as `&`. A time
 * such as 10:20:30 is fine. If a look at a real card shows that they stay, this line can go.
 */
const UNPROVEN = /:(?!(?<=\d:)\d\d:\d)[\p{L}\p{M}\p{N}_+'-]+:|&(?:#\w+|\w+);/u;
/** The letters and digits that Unicode has for formulas: bold, italic and others by themselves. With them anybody could draw a label like ours. */
const STYLED = /[\u{1D400}-\u{1D7FF}]/u;
const LETTER = /\p{L}/u;
/**
 * After its last letter or digit a line has only what means the same at its other end: common punctuation, a percent sign or a currency. Most of
 * those that are Hebrew or Arabic do not move at all. Every other sign is refused, as the minus in "40-", or the cross behind the second of two
 * names, which would stand before the first. A list of what may not stand there would never be complete.
 */
const SETTLED = /[\p{L}\p{Nd}]\p{M}*[\s.,!?:;%'"\u2019\u201D\u00BB)\]\u2026\p{Sc}\u05BE\u05C3\u05F3\u05F4\u060C\u061B\u061F\u066A\u06D4]*$/u;
/**
 * Slack does not support writing from right to left, so a paragraph may run from left to right whatever it holds. In the wrong direction a
 * line of such a text is read from another end when it starts with a bracket, a sign or a number, and what stands after its last word and
 * number moves to the other side. Between a first letter and the last letter or digit nothing moves: random lines were compared in a browser,
 * in both directions.
 */
function keepsDirection(text: string): boolean {
  // The marks around a name only keep it apart. Whether Slack heeds them is not known either.
  const bare = text.replace(/[\u2068\u2069]/g, ""), turns = (part: string) => orderMayMislead("our words", part);
  return !turns(bare) || bare.split("\n").every((part) => { const letter = LETTER.exec(part); return !part.trim() || (letter !== null && (letter.index === 0 || !turns(letter[0])) && SETTLED.test(part)); });
}
/** Whether a text fits in one block and is drawn unchanged, as far as anybody knows. */
export const shows = (text: string): boolean => text.trim() !== "" && text.length <= SECTION && !UNPROVEN.test(text) && !STYLED.test(text) && keepsDirection(text);
