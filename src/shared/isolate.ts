import { orderMayMislead } from "./reading-order";

/**
 * A name or a title inside a sentence of ours that is plain text, where `<bdi>` cannot stand. The invisible characters around it do the same:
 * it keeps its own direction, and our words keep theirs. A text that is written from left to right stays as it is.
 */
export const isolate = (text: string) => (orderMayMislead(text, "a") ? `\u2068${text}\u2069` : text);
