import { describe, expect, it } from "vitest";
import { finishedTask, observationPaused, terminalTask, waitingTask } from "./task-state";

describe("task states", () => {
  it.each(["COMPLETED", "FAILED", "CANCELED", "REJECTED"])("%s is final and paused, with or without its prefix", (state) => {
    for (const name of [state, `TASK_STATE_${state}`]) { expect(terminalTask(name)).toBe(true); expect(observationPaused(name)).toBe(true); }
  });
  it.each(["INPUT_REQUIRED", "AUTH_REQUIRED"])("%s is paused but not final", (state) => {
    for (const name of [state, `TASK_STATE_${state}`]) { expect(terminalTask(name)).toBe(false); expect(waitingTask(name)).toBe(true); expect(observationPaused(name)).toBe(true); }
  });
  it.each(["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_UNSPECIFIED", "", "completed"])("%s is neither", (state) => {
    expect(terminalTask(state)).toBe(false); expect(waitingTask(state)).toBe(false); expect(observationPaused(state)).toBe(false);
  });
  it("pauses on a plain message, which has no task to follow", () => {
    expect(observationPaused("MESSAGE_ONLY")).toBe(true); expect(terminalTask("MESSAGE_ONLY")).toBe(false);
  });
  it("counts a task closed here as finished, whatever its state says", () => {
    expect(finishedTask({ state: "TASK_STATE_WORKING", terminalAt: new Date() })).toBe(true);
    expect(finishedTask({ state: "TASK_STATE_FAILED", terminalAt: null })).toBe(true);
    expect(finishedTask({ state: "TASK_STATE_WORKING", terminalAt: null })).toBe(false);
  });
});
