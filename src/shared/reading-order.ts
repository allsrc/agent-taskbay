/** Invisible characters that turn the order of what follows them around. */
const TURNS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/** The blocks that Unicode keeps for writing from right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko and their relatives, their marks and digits included. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
/** Letters, and the numbers and signs that are made of them, such as a Roman numeral or a circled letter. */
const LETTER = /[\p{L}\p{Nl}\u249C-\u24E9\u{1F110}-\u{1F1AC}]/gu;
/** What points to one side and is drawn the same in both directions. Brackets and ">" are turned around with the text, so they keep their meaning. */
const ARROW = /[\u02C2\u02C3\u2190-\u21FF\u23E9-\u23EF\u25B2-\u25C5\u261A-\u261F\u2794\u2798-\u27AF\u27B1-\u27BE\u27F0-\u27FF\u2900-\u297F\u2B00-\u2B11\u2B30-\u2B4F\u2B5A-\u2BB9\u2BEC-\u2BEF\uFFE9-\uFFEC\u{1F446}-\u{1F449}\u{1F500}-\u{1F504}\u{1F519}-\u{1F51D}\u{1F800}-\u{1F8FF}]/u;
/** One number that is never torn apart: digits of one kind, with single signs between them as in an amount, a date or a time. */
const NUMBER = /[0-9]+(?:[.,:/][0-9]+)*|[\u0660-\u0669]+(?:[.,:/\u060C\u066B\u066C][\u0660-\u0669]+)*|[\u06F0-\u06F9]+(?:[.,:/\u060C\u066B\u066C][\u06F0-\u06F9]+)*|\p{N}/gu;

/**
 * Whether a person may see the parts of these texts in another order than they are sent in. Around characters that are written from right to
 * left, numbers run from right to left too, and an arrow still points to the right. So "from 40 → 9000" can read as "from 9000 → 40", in a
 * mix of both directions and in a text that is written from right to left throughout. Such a text is safe only without a letter of the other
 * direction, without an arrow, and with no more than one number in a line. Pass everything that is read together: a mark in one text and the
 * words in another mislead just the same.
 */
export function orderMayMislead(...texts: readonly string[]): boolean {
  const all = texts.join("\n");
  if (TURNS.test(all)) return true;
  if (!RIGHT_TO_LEFT.test(all)) return false;
  const letters = all.match(LETTER) ?? [];
  return !letters.some((letter) => RIGHT_TO_LEFT.test(letter)) || letters.some((letter) => !RIGHT_TO_LEFT.test(letter))
    || ARROW.test(all) || all.split("\n").some((line) => (line.match(NUMBER) ?? []).length > 1);
}
