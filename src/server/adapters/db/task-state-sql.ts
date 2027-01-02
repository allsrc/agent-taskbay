import { TERMINAL_TASK_STATES } from "../../domain/task-state";

/** The final task states as an SQL list, for `state in …`. Fixed names, never input. */
export const TERMINAL_STATES_SQL = `(${TERMINAL_TASK_STATES.map((state) => `'${state}'`).join(", ")})`;
