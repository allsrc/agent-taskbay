/**
 * What counts for nothing at the ends of a conversation ID: braces, and every character that a usual trim function removes. JavaScript,
 * Python, Java, Go and .NET do not agree on them, and an agent may use any of these, so this is all of them together. NUL is missing
 * because no ID that can be stored has one.
 */
const IGNORED_AT_ENDS: ReadonlyArray<readonly [first: number, last: number]> = [
  [0x0001, 0x0020], [0x007b, 0x007b], [0x007d, 0x007d], [0x0085, 0x0085], [0x00a0, 0x00a0], [0x1680, 0x1680], [0x180e, 0x180e],
  [0x2000, 0x200b], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
];
/** The same characters one by one, as `\uXXXX`. Regular expressions and SQL both read that. */
export const IGNORED_AT_ENDS_ESCAPED = IGNORED_AT_ENDS.flatMap(([first, last]) =>
  Array.from({ length: last - first + 1 }, (_, offset) => `\\u${(first + offset).toString(16).padStart(4, "0")}`)).join("");
const ENDS = new RegExp(`^[${IGNORED_AT_ENDS_ESCAPED}]+|[${IGNORED_AT_ENDS_ESCAPED}]+$`, "g");

/**
 * How conversation IDs are compared. An agent may take "ABC", "abc" and "{abc}" for one conversation, as many do with a UUID, so Taskbay
 * must not take them for three. Only A to Z change, because that is the same in every database and language setting.
 */
export function conversationKey(contextId: string | null | undefined): string {
  return (contextId ?? "").replace(ENDS, "").replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}
/** Whether two IDs may mean one conversation. An empty ID names none. */
export const sameConversation = (a: string | null | undefined, b: string | null | undefined) => conversationKey(a) !== "" && conversationKey(a) === conversationKey(b);
