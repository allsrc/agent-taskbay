import { HELD_KINDS } from "../../application/ports/command-dispatch";

/**
 * Whether the message of a command may have reached the agent. One that the agent refused counts: it may have kept the text all the same.
 * One that Taskbay held back, or that failed before it was sent, never left.
 */
export const sentSql = (command: string) => `(${command}.status in ('dispatching', 'succeeded', 'uncertain')
  or ${command}.status = 'rejected' and coalesce(${command}.error_kind, '') not in (${HELD_KINDS.map((kind) => `'${kind}'`).join(", ")}))`;
