/** Invisible characters that turn the order of what follows them around. */
const TURNS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
/** The blocks that Unicode keeps for writing from right to left: Hebrew, Arabic, Syriac, Thaana, N'Ko and their relatives, their marks and digits included. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const LETTER = /\p{L}/gu;

/**
 * Whether a person may see the parts of these texts in another order than they are sent in. After a character that is written from right to
 * left, numbers run from right to left too, until the next letter of the other direction. So one mark that looks like a colon lets
 * "from 40 → 9000" read as "from 9000 → 40". A text written from right to left throughout is normal to its readers; a mix of both is not
 * safe, and neither is such a mark without a letter of its own script. Pass everything that is read together: a mark in one text and the
 * words in another mislead just the same.
 */
export function orderMayMislead(...texts: readonly string[]): boolean {
  const all = texts.join("\n");
  if (TURNS.test(all)) return true;
  if (!RIGHT_TO_LEFT.test(all)) return false;
  const letters = all.match(LETTER) ?? [];
  return !letters.some((letter) => RIGHT_TO_LEFT.test(letter)) || letters.some((letter) => !RIGHT_TO_LEFT.test(letter));
}
