import { expect, it, vi } from "vitest";
import { CommandError } from "@/server/application/services/task-command";

const commands = vi.hoisted(() => ({ wait: vi.fn() }));
vi.mock("@/server/http/authenticated-route", () => ({ authenticatedRoute: (_permission: string, handler: unknown) => handler }));
vi.mock("@/server/runtime/agent-registry", () => ({ agentRegistry: () => ({ as: () => ({ get: async (id: string) => ({ id }) }) }) }));
vi.mock("@/server/runtime/commands", () => ({ acceptCommand: async () => ({ id: "command" }), waitForCommand: commands.wait, compatibilityCommandKey: () => "key" }));
import { POST } from "./route";

const post = async () => (await POST(new Request("http://localhost/api/agents/a/stream", { method: "POST", body: JSON.stringify({ text: "Hi" }) }), { params: Promise.resolve({ agentId: "a" }) })).text();

it("says why a message was held and what helps, and nothing of its own failures", async () => {
  commands.wait.mockRejectedValueOnce(new CommandError("Not sent: lost.", 409, "approval_unknown", { readAgain: true }));
  const held = await post();
  expect(held).toContain("event: error"); expect(held).toContain('"kind":"approval_unknown","message":"Not sent: lost.","details":{"readAgain":true}');
  commands.wait.mockRejectedValueOnce(new Error("secret"));
  expect(await post()).not.toContain("secret");
});
