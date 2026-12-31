import type { ThreadMessage } from "../../../shared/task-types";

/** Someone in Taskbay sent it, but the command does not say who, several people used its ID, or that person is no longer known here. */
const UNKNOWN_SENDER = "Unknown sender";

/** The person as a view names them. */
export function messageSender(userId: string | null, names: Record<string, string>): NonNullable<ThreadMessage["sender"]> {
  return { userId, name: (userId && names[userId]) || UNKNOWN_SENDER };
}
