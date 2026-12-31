/** Who sent one message to an agent. `userId` is null when the command was stored without an author, or when several people used the message's ID. */
export interface MessageAuthor {
  taskId: string;
  messageId: string;
  userId: string | null;
  /** The approval request whose approved text the message is. Then `userId` is the person who approved it. */
  approvalId: string | null;
}

/** The people behind a task, for display. Whoever asks has already read the task. */
export interface TaskPeople {
  /** The authors of messages that went out from Taskbay; one that did not is left out. One query for the whole list. */
  authors(organizationId: string, messages: ReadonlyArray<{ taskId: string; messageId: string }>): Promise<MessageAuthor[]>;
  /** Display names by user ID, for people in this organization only. */
  names(organizationId: string, userIds: readonly string[]): Promise<Record<string, string>>;
}
