/**
 * What the database can hold. It cannot store a NUL character, half of a character that takes two code units, very deep JSON, or an ID
 * longer than its column. A person's input with any of these is refused before anything happens. What an agent sends is repaired and
 * stored: an answer that Taskbay loses is an answer nobody sees, and a question in it that nobody was asked.
 */
export const MAX_ID_LENGTH = 512;
export const MAX_JSON_DEPTH = 100;

const REPLACEMENT = "\uFFFD";
const TOO_DEEP = "[nested too deeply to store]";
const isStorable = (text: string) => !text.includes("\0") && text.isWellFormed();
const repaired = (text: string) => (isStorable(text) ? text : text.replaceAll("\0", REPLACEMENT).toWellFormed());

/** Why a value from a person cannot be stored, or undefined. The one check for every way in. */
export function notStorable(value: unknown, depth = 0): string | undefined {
  if (typeof value === "string") return isStorable(value) ? undefined : "The text contains a character that cannot be stored. Remove it and try again.";
  if (typeof value !== "object" || value === null) return undefined;
  if (depth >= MAX_JSON_DEPTH) return `The data is nested more than ${MAX_JSON_DEPTH} levels deep.`;
  for (const [key, child] of Object.entries(value)) {
    const reason = (Array.isArray(value) ? undefined : notStorable(key)) ?? notStorable(child, depth + 1);
    if (reason) return reason;
  }
  return undefined;
}

/** A copy that can be stored. Anything that already can is returned as it is. */
export function storable<T>(value: T, depth = 0): T {
  if (typeof value === "string") return repaired(value) as T;
  if (typeof value !== "object" || value === null || value instanceof Date) return value;
  if (depth >= MAX_JSON_DEPTH) return TOO_DEEP as T;
  if (Array.isArray(value)) {
    const items = value.map((item) => storable(item, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items as T : value;
  }
  const entries = Object.entries(value).map(([key, child]) => [repaired(key), storable(child, depth + 1)] as const);
  return entries.some(([key, child]) => (value as Record<string, unknown>)[key] !== child) ? Object.fromEntries(entries) as T : value;
}

/** The start of a text, without half a character at the end. */
export function cut(text: string, length: number): string {
  const start = text.slice(0, length);
  return start.isWellFormed() ? start : text.slice(0, length - 1);
}
