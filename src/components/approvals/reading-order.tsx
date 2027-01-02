import { Callout } from "@/components/patterns/data-display";
import { orderMayMislead } from "@/shared/reading-order";

export type NamedText = [label: string, text: string];

/** Control characters that nobody sees. A line break and a tab are left as they are. */
const UNSEEN = "(?![\\n\\t]|\\r\\n)\\p{Cc}|(?=\\p{Default_Ignorable_Code_Point})\\p{Cf}";
/** Marks that no language needs on one letter: the seventh in a row, or the fifth without a width of its own. Such a pile is painted over the lines around it. */
const TOO_MANY = "(?<=\\p{M}{6})\\p{M}|(?<=(?:[\\p{Mn}\\p{Me}]\\p{Mc}*){4})[\\p{Mn}\\p{Me}]";
const PILE = new RegExp(TOO_MANY, "u"), NAMED = new RegExp(`${UNSEEN}|${TOO_MANY}`, "gu");
const withNames = (text: string) => text.replace(NAMED, (character) => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);

/** Letters in a row that are written from right to left, with their points. The blocks are those of `orderMayMislead`. Digits are left out: they run from left to right. */
const WORD = /((?:(?=\p{L})[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]\p{M}*)+)/u;
/** The characters in the order in which they are sent. Within such a word they keep their own direction, or nobody could read it. */
const inOrder = (text: string) => withNames(text).split(WORD).map((piece, index) => (index % 2 ? <bdi key={index}>{piece}</bdi> : piece));

/**
 * Shows texts that a decision is about once more, in the order of their characters, if a person may read them in another order than they
 * are sent in, or if marks pile up in them. Nothing otherwise. `beside` is read together with them but shown elsewhere.
 */
export function ReadingOrder({ texts, beside = [], className = "mt-3" }: { texts: readonly NamedText[]; beside?: readonly string[]; className?: string }) {
  const mixed = orderMayMislead(...beside, ...texts.map(([, text]) => text));
  // Beside a Latin letter, any character that is written from right to left counts: so these are the texts that have one.
  const turned = (text: string) => mixed && orderMayMislead(text, "a");
  const affected = texts.filter(([, text]) => turned(text) || PILE.test(text));
  if (!affected.length) return null;
  const turns = affected.some(([, text]) => turned(text)), piles = affected.some(([, text]) => PILE.test(text));
  return (
    <Callout tone="warning" className={className}>
      <div data-testid="reading-order">
        <p>
          {turns && "Parts of this text run from right to left, so it can look different from what is sent. "}
          {piles && "So many marks stand on one letter that they can cover other words. "}
          {turns ? "In the order in which it is sent:" : "With the marks named that are too many:"}
        </p>
        {affected.map(([label, text]) => (
          <div key={label} className="mt-2">
            <p className="text-xs">{label}</p>
            <bdo dir="ltr" className="text-foreground block break-words whitespace-pre-wrap">{inOrder(text)}</bdo>
          </div>
        ))}
      </div>
    </Callout>
  );
}
