import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccessAdminError } from "@/server/application/ports/people";
import { AuthorizationError } from "@/server/application/ports/identity";

const service = vi.hoisted(() => ({ create: vi.fn(), setEnabled: vi.fn(), add: vi.fn(), read: vi.fn() }));
const person = vi.hoisted(() => ({ userId: "u", organizationId: "org", membershipId: "m", displayName: "Ada", role: "admin" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/server/runtime/identity", () => ({ SESSION_COOKIE: "session", requiredOrigin: () => ({ development: true }), resolvePrincipal: async () => person, withPrincipal: (_: unknown, work: () => unknown) => work() }));
vi.mock("@/server/runtime/rate-limit", () => ({ memberRateLimit: async () => undefined }));
vi.mock("@/server/runtime/access-administration", async () => ({
  AccessAdminError: (await import("@/server/application/ports/people")).AccessAdminError,
  teamService: () => service, peopleService: () => service, grantService: () => service, signInIssuer: () => "https://idp.test", readAccessAdministration: service.read,
}));
import { GET, POST } from "./route";

const TEAM = "10000000-0000-4000-8000-000000000001";
async function post(body: unknown) {
  const response = await POST(new Request("http://localhost/api/admin/security", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), undefined);
  return { status: response.status, body: await response.json() };
}

describe("/api/admin/security", () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it("hands the signed-in person and their organization to the rules, and the provider's address from the configuration", async () => {
    expect(await post({ action: "enableTeam", teamId: TEAM })).toEqual({ status: 200, body: { updated: true } });
    expect(service.setEnabled).toHaveBeenCalledWith(expect.objectContaining({ kind: "person", userId: "u", surface: "web" }), "org", TEAM, true);
    await post({ action: "disableTeam", teamId: TEAM });
    expect(service.setEnabled).toHaveBeenLastCalledWith(expect.anything(), "org", TEAM, false);
    await post({ action: "provisionMember", subject: "bo", displayName: "Bo", role: "viewer" });
    expect(service.add).toHaveBeenCalledWith(expect.anything(), "org", { issuer: "https://idp.test", subject: "bo", displayName: "Bo", role: "viewer" });
  });

  it("shows a refusal with its text, status and kind", async () => {
    service.create.mockRejectedValue(new AccessAdminError("There is already an enabled team with this name.", 409, "team_name_taken"));
    expect(await post({ action: "createTeam", name: "Ops" })).toEqual({ status: 409, body: { error: { message: "There is already an enabled team with this name.", kind: "team_name_taken" } } });
    service.create.mockRejectedValue(new AuthorizationError());
    expect(await post({ action: "createTeam", name: "Ops" })).toEqual({ status: 403, body: { error: { message: "This action is not permitted." } } });
  });

  it("never shows an unexpected error, and logs its name only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = Object.assign(new Error("insert into \"teams\" values ('private')"), { status: 418 });
    const plain = { status: 500, body: { error: { message: "Something went wrong on the server. Try again." } } };
    service.create.mockRejectedValue(secret); service.read.mockRejectedValue(secret);
    expect(await post({ action: "createTeam", name: "Ops" })).toEqual(plain);
    const read = await GET(new Request("http://localhost/api/admin/security"), undefined);
    expect({ status: read.status, body: await read.json() }).toEqual(plain);
    expect(log.mock.calls).toEqual([["[agent-taskbay] access administration failed: Error"], ["[agent-taskbay] access administration failed: Error"]]);
    log.mockRestore();
  });

  it("refuses what it cannot read before any rule runs", async () => {
    for (const body of [{ action: "createTeam", name: " " }, { action: "createTeam", name: "Ops", organizationId: "other" }, { action: "renameEverything" }, { action: "provisionMember", subject: "bo", displayName: "Bo", role: "viewer", issuer: "https://evil.test" }])
      expect((await post(body)).status).toBe(400);
    expect(await post("{")).toEqual({ status: 400, body: { error: { message: "Invalid request JSON." } } });
    expect(service.create).not.toHaveBeenCalled(); expect(service.add).not.toHaveBeenCalled();
  });
});
