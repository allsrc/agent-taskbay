/** Invisible characters that turn the order of what follows them around. */
const TURNS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/** The blocks that Unicode keeps for writing from right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko and their relatives, their marks and digits included. */
const RIGHT_TO_LEFT = "[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFE\\u{10800}-\\u{10FFF}\\u{1E800}-\\u{1EFFF}]";
const ANY = new RegExp(RIGHT_TO_LEFT, "u"), LETTER = new RegExp(`(?=\\p{L})${RIGHT_TO_LEFT}`, "u");
/** Emoji that point to one side and do not turn around with the text: arrows, media keys, hands and fists. */
const POINTING = "[\\u2194-\\u21AA\\u23E9-\\u23EF\\u25B6\\u25C0\\u27A1\\u2934-\\u2B07\\u{1F446}-\\u{1F449}\\u{1F4F2}\\u{1F500}-\\u{1F504}\\u{1F519}-\\u{1F51D}\\u{1F91B}\\u{1F91C}\\u{1FAF1}\\u{1FAF2}\\u{1FAF7}\\u{1FAF8}]";
/** Emoji that count as letters from left to right, such as a flag. */
const LETTERLIKE = "[\\u2139\\u24C2\\u3297\\u3299\\u{1F170}-\\u{1F251}]";
/**
 * What may stand beside letters from right to left: it takes their direction, and it means the same in both, because it is turned around with
 * the text or does not point anywhere. A list of what may not would never be complete: Unicode has thousands of signs that count as letters
 * of the other direction or that point to one side. Digits are counted below.
 */
const HARMLESS = new RegExp([RIGHT_TO_LEFT, "[\\s!-@[-`{-~\\p{Sc}]",
  // Joiners, selectors, common marks, signs of punctuation and arithmetic, small raised digits and fractions, points, ticks, crosses, stars and simple shapes.
  "[\\u0300-\\u036F\\u200C\\u200D\\uFE0E\\uFE0F\\u00A1\\u00A7\\u00A9\\u00AB\\u00AE\\u00B0-\\u00B3\\u00B6\\u00B7\\u00B9\\u00BB-\\u00BF\\u00D7\\u00F7\\u2010-\\u2022\\u2026\\u2030\\u2032\\u2033\\u2039\\u203A\\u20D0-\\u20F0\\u2116\\u2122\\u2212\\u2248\\u2260\\u2264\\u2265\\u25A0\\u25A1\\u25AA\\u25AB\\u25C6\\u25C7\\u25CB\\u25CF\\u2605\\u2606\\u2713-\\u2718]",
  `(?!${POINTING}|${LETTERLIKE})\\p{Emoji}`].join("|"), "gu");
/** One number that is never torn apart: digits of one kind, with single signs between them as in an amount, a date or a time. */
const NUMBER = /[0-9]+(?:[.,:/][0-9]+)*|[\u0660-\u0669]+(?:[.,:/\u060C\u066B\u066C][\u0660-\u0669]+)*|[\u06F0-\u06F9]+(?:[.,:/\u060C\u066B\u066C][\u06F0-\u06F9]+)*|\p{N}/gu;

/**
 * Whether a person may see the parts of these texts in another order than they are sent in. Around characters that are written from right to
 * left, numbers run from right to left too, and an arrow still points to the right. So "from 40 → 9000" can read as "from 9000 → 40", in a
 * mix of both directions and in a text that is written from right to left throughout. Such a text is safe only with a letter from right to
 * left, with nothing beside it that is not known to be harmless, and with no more than one number in a line. Pass everything that is read
 * together: a mark in one text and the words in another mislead just the same. Every text must be drawn in a paragraph of its own, whose
 * direction comes from the text, as with dir="auto", and never from the page. In the wrong direction even "40 → 9000" alone is turned
 * around, and a Hebrew line that starts with a bracket or a number begins with another word.
 */
export function orderMayMislead(...texts: readonly string[]): boolean {
  const all = texts.join("\n");
  if (TURNS.test(all)) return true;
  return ANY.test(all) && (!LETTER.test(all) || all.replace(HARMLESS, "") !== "" || all.split("\n").some((line) => (line.match(NUMBER) ?? []).length > 1));
}
