export { COMMAND_TOPIC } from "../ports/command-dispatch";
export class CommandError extends Error {
  /** `kind` tells a client why: an A2A refusal kind, `uncertain`, or a Taskbay code such as `task_terminal`. Never agent text. */
  constructor(message: string, public readonly status: number, public readonly kind?: string, public readonly details?: Record<string, unknown>) { super(message); }
}
