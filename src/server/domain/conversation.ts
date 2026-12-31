/**
 * How conversation IDs are compared. An agent may take "ABC", "abc" and "{abc}" for one conversation, as many do with a UUID, so Taskbay
 * must not take them for three. Only A to Z change, because that is the same in every database and language setting.
 */
export function conversationKey(contextId: string | null | undefined): string {
  return (contextId ?? "").replace(/^[ \t\r\n{}]+|[ \t\r\n{}]+$/g, "").replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}
/** Whether two IDs may mean one conversation. An empty ID names none. */
export const sameConversation = (a: string | null | undefined, b: string | null | undefined) => conversationKey(a) !== "" && conversationKey(a) === conversationKey(b);
