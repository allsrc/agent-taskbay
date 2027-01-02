/** The states in which a task is final: the agent never changes it again. */
export const TERMINAL_TASK_STATES: readonly string[] = ["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_REJECTED"];
/** Every state an agent can report, except "unspecified". */
export const TASK_STATES: readonly string[] = ["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED", ...TERMINAL_TASK_STATES];
/** The states in which the agent waits for a person. */
export const WAITING_TASK_STATES: readonly string[] = ["TASK_STATE_INPUT_REQUIRED", "TASK_STATE_AUTH_REQUIRED"];

/** Some events name a state without its `TASK_STATE_` prefix. */
const among = (states: readonly string[], state: string) => states.includes(state) || states.includes(`TASK_STATE_${state}`);

export const terminalTask = (state: string): boolean => among(TERMINAL_TASK_STATES, state);
/** A task that is final by its state, or that was closed here. */
export const finishedTask = (task: { state: string; terminalAt?: Date | null }): boolean => Boolean(task.terminalAt) || terminalTask(task.state);
/** Whether the agent waits for a person. */
export const waitingTask = (state: string): boolean => among(WAITING_TASK_STATES, state);
/** Whether there is nothing to follow for now: the task is final, waits for a person, or was a plain message. */
export const observationPaused = (state: string): boolean => terminalTask(state) || waitingTask(state) || state === "MESSAGE_ONLY";
