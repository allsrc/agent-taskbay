import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandError } from "@/server/application/services/task-command";

const run = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("@/server/http/authenticated-route", () => ({ authenticatedRoute: (_permission: string, handler: unknown) => handler }));
vi.mock("@/server/runtime/agent-registry", () => ({ agentRegistry: () => ({ as: () => ({ get: async (id: string) => ({ id }) }) }) }));
vi.mock("@/server/runtime/ag-ui", () => ({ agUiEnabled: () => true, startAgUiRun: run.start }));
import { POST } from "./route";

const post = (body = "{}") => POST(new Request("http://localhost/api/agents/a/ag-ui", { method: "POST", body }), { params: Promise.resolve({ agentId: "a" }) });

describe("an AG-UI run that does not start", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => undefined); });

  it("says why it was refused", async () => {
    run.start.mockRejectedValueOnce(new CommandError("That interrupt is no longer open.", 409));
    const refused = await post();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { message: "That interrupt is no longer open." } });
    expect((await post("not json")).status).toBe(400);
  });

  it("answers a failure of its own as one, without its text", async () => {
    run.start.mockRejectedValueOnce(new Error('relation "message_projections" does not exist'));
    const failed = await post();
    expect(failed.status).toBe(503);
    const text = await failed.text();
    expect(text).toContain("same runId");
    expect(text).not.toContain("message_projections");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("message_projections");
  });
});
