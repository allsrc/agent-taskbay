import { describe, expect, it } from "vitest";
import { parseCommandRequest } from "./accept-command";
import { sendTarget } from "./approval-gate";

describe("what a message can reach", () => {
  it("reads the task, the conversation and the references", () => {
    expect(sendTarget({ taskId: "t", contextId: "c", referenceTaskIds: ["a", "b"], text: "Hi" })).toEqual({ taskId: "t", contextId: "c", referenceTaskIds: ["a", "b"] });
  });
  it("takes nothing for a target that is not one", () => {
    const nothing = { taskId: null, contextId: null, referenceTaskIds: [] };
    expect(sendTarget({ text: "Hi" })).toEqual(nothing);
    expect(sendTarget({ taskId: "", contextId: "", referenceTaskIds: "a" })).toEqual(nothing);
    expect(sendTarget({ taskId: 1, contextId: null, referenceTaskIds: [1, null] })).toEqual(nothing);
  });
});

describe("the marks of a real approval", () => {
  const read = (config: object) => () => parseCommandRequest("agent", { text: "Hi", config });
  it("are refused from callers", () => {
    for (const field of ["metadata", "requestMetadata"]) for (const key of ["approval", "decision"]) expect(read({ [field]: { [key]: {} } }), `${field}.${key}`).toThrow("reserved for approvals");
  });
  it("leave other metadata alone", () => { expect(read({ metadata: { a2uiClientCapabilities: {}, note: { approval: true } }, requestMetadata: { trace: 1 } })).not.toThrow(); });
});
