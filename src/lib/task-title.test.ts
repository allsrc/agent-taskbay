import { describe, expect, it } from "vitest";
import { groupConversations } from "./conversations";
import { taskTitle } from "../shared/task-view";
import type { DurableTaskView } from "../shared/task-types";

const task = (extra: Partial<DurableTaskView> = {}): DurableTaskView => ({ localId: "l", taskId: "3f9a2c1d-0000", tenant: "", agentId: "a", agentName: "Billing agent", kind: "task",
  state: "TASK_STATE_WORKING", createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", messages: [], artifacts: [], referenceLinks: {}, ...extra });
const say = (role: "user" | "agent", text: string) => ({ id: `${role}-${text}`, role, parts: [{ kind: "text", mediaType: "text/plain", value: text }], timestamp: "2026-10-01T00:00:00Z" }) as DurableTaskView["messages"][number];

describe("title of a task", () => {
  it("is its stored title, wherever it was started", () => {
    for (const origin of ["discovered", "created"] as const)
      expect(taskTitle(task({ origin, title: "Reconcile invoices", messages: [say("agent", "Hi"), say("user", "Please check")] }))).toBe("Reconcile invoices");
  });
  it("is else what a person first wrote", () => {
    for (const origin of ["discovered", "created"] as const)
      expect(taskTitle(task({ origin, title: " ", messages: [say("agent", "Hi"), say("user", "Please check"), say("user", "Again")] }))).toBe("Please check");
  });
  it("is else a short task ID, never the agent's words or its name", () => {
    for (const origin of ["discovered", "created"] as const) {
      expect(taskTitle(task({ origin }))).toBe("Task 3f9a2c1d");
      expect(taskTitle(task({ origin, messages: [say("agent", "Which ledger should I use?")] }))).toBe("Task 3f9a2c1d");
    }
  });
  it("is cut to the length a screen has room for", () => {
    expect(taskTitle(task({ title: "Reconcile invoices" }), 10)).toBe("Reconcile…");
  });
});

describe("title of a conversation nobody wrote the first line of", () => {
  it("is named after its first task", () => {
    for (const origin of ["discovered", "created"] as const)
      expect(groupConversations([task({ origin, contextId: "c", messages: [say("agent", "Which ledger should I use?")] })])[0].title).toBe("Task 3f9a2c1d");
    expect(groupConversations([task({ contextId: "c", title: "Reconcile invoices" })])[0].title).toBe("Reconcile invoices");
  });
  it("still starts from the person's message", () => {
    expect(groupConversations([task({ contextId: "c", messages: [say("user", "Deploy it")] })])[0].title).toBe("Deploy it");
  });
});
