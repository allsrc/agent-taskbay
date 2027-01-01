import { Callout } from "@/components/patterns/data-display";
import { orderMayMislead } from "@/shared/reading-order";

export type NamedText = [label: string, text: string];

/** Control characters that nobody sees. A line break and a tab are left as they are. */
const UNSEEN = /(?![\n\t]|\r\n)\p{Cc}|(?=\p{Default_Ignorable_Code_Point})\p{Cf}/gu;
const withNames = (text: string) => text.replace(UNSEEN, (character) => `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);

/**
 * Shows texts that a decision is about once more, in the order of their characters, if a person may read them in another order than they
 * are sent in. Nothing otherwise. `beside` is read together with them but shown elsewhere.
 */
export function ReadingOrder({ texts, beside = [], className = "mt-3" }: { texts: readonly NamedText[]; beside?: readonly string[]; className?: string }) {
  if (!orderMayMislead(...beside, ...texts.map(([, text]) => text))) return null;
  // Beside a Latin letter, any character that is written from right to left counts: so these are the texts that have one.
  const affected = texts.filter(([, text]) => orderMayMislead(text, "a"));
  if (!affected.length) return null;
  return (
    <Callout tone="warning" className={className}>
      <div data-testid="reading-order">
        <p>Parts of this text run from right to left, so it can look different from what is sent. In the order in which it is sent:</p>
        {affected.map(([label, text]) => (
          <div key={label} className="mt-2">
            <p className="text-xs">{label}</p>
            <bdo dir="ltr" className="text-foreground block break-words whitespace-pre-wrap">{withNames(text)}</bdo>
          </div>
        ))}
      </div>
    </Callout>
  );
}
