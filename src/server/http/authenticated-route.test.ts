import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const signedIn = vi.hoisted(() => ({ cookies: [] as string[] }));
const limits = vi.hoisted(() => ({ check: async () => undefined as void }));
vi.mock("next/headers", () => ({ cookies: async () => { const value = signedIn.cookies.shift(); return { get: () => value ? { value } : undefined }; } }));
vi.mock("../runtime/identity", async (original) => ({ ...await original<typeof import("../runtime/identity")>(),
  resolvePrincipal: async (cookie?: string) => cookie ? { userId: cookie, membershipId: cookie, organizationId: "org", displayName: cookie, role: "viewer" } : undefined }));
vi.mock("../runtime/rate-limit", () => ({ memberRateLimit: () => limits.check(), publicSecurityRateLimit: () => limits.check() }));
import { POST as receivePush } from "@/app/api/webhooks/a2a/[registrationId]/route";
import type { PersonActor } from "../application/ports/actor";
import { RateLimitError } from "../application/ports/rate-limit";
import { authenticatedRoute, verifyMutationOrigin } from "./authenticated-route";
const config = { A2A_AUTH_MODE: "oidc", A2A_OIDC_ISSUER: "https://idp.test", A2A_OIDC_CLIENT_ID: "client",
  A2A_OIDC_CLIENT_SECRET: "secret", A2A_AUTH_ORIGIN: "https://console.test", A2A_AUTH_ORGANIZATION_SLUG: "local", A2A_AUTH_FLOW_KEY: "ab".repeat(32) };
afterEach(() => vi.unstubAllEnvs());
describe("SEC-004 HTTP authentication coverage", () => {
  it("requires an exact configured Origin for cookie-authenticated mutations, ignoring forwarded host claims", () => {
    for (const [key, value] of Object.entries(config)) vi.stubEnv(key, value);
    const request = (headers: Record<string, string>) => new Request("http://internal-proxy/api/agents", { method: "POST", headers });
    expect(() => verifyMutationOrigin(request({ Origin: "https://console.test" }))).not.toThrow();
    expect(() => verifyMutationOrigin(request({}))).toThrow();
    expect(() => verifyMutationOrigin(request({ Origin: "https://evil.test", "X-Forwarded-Host": "console.test" }))).toThrow();
    expect(() => verifyMutationOrigin(request({ Origin: "https://console.test", "Sec-Fetch-Site": "cross-site" }))).toThrow();
  });
  it("admits only same-port loopback aliases for development browser mutations", () => {
    vi.stubEnv("A2A_AUTH_MODE", "development"); vi.stubEnv("A2A_ALLOW_DEVELOPMENT_AUTH", "true");
    const request = (origin: string) => new Request("http://localhost:3103/api/admin/security", {method: "POST", headers: {Origin: origin}});
    expect(() => verifyMutationOrigin(request("http://127.0.0.1:3103"))).not.toThrow();
    expect(() => verifyMutationOrigin(request("http://[::1]:3103"))).not.toThrow();
    for (const origin of ["http://127.0.0.1:3104", "https://127.0.0.1:3103", "http://evil.test:3103", "null"])
      expect(() => verifyMutationOrigin(request(origin))).toThrow();
  });
  it("tells each of two simultaneous requests who is acting, and turns away a request without a session", async () => {
    const handler = vi.fn(async (_request: Request, _context: unknown, actor: PersonActor) => { await new Promise((done) => setTimeout(done, 5)); return Response.json({ userId: actor.userId, surface: actor.surface }); });
    const GET = authenticatedRoute("read", handler, "web");
    signedIn.cookies.push("ana", "ben");
    const answers = await Promise.all([1, 2].map(async () => (await GET(new Request("http://localhost/api/tasks"), {})).json()));
    expect(answers).toEqual([{ userId: "ana", surface: "web" }, { userId: "ben", surface: "web" }]);
    expect((await GET(new Request("http://localhost/api/tasks"), {})).status).toBe(401);
    expect(handler).toHaveBeenCalledTimes(2);
  });
  it("says how long to wait when a budget is spent, to a person and to an agent that calls back", async () => {
    const GET = authenticatedRoute("read", async () => Response.json({}), "web"), waits: unknown[] = [];
    for (const error of [new RateLimitError(12_300), new RateLimitError(1), Object.assign(new Error("Slow down."), { status: 429 })]) {
      limits.check = async () => { throw error; };
      signedIn.cookies.push("ana");
      const answer = await GET(new Request("http://localhost/api/tasks"), {});
      waits.push([answer.status, answer.headers.get("Retry-After")]);
    }
    expect(waits).toEqual([[429, "13"], [429, "1"], [429, "60"]]);
    limits.check = async () => { throw new RateLimitError(12_300); };
    const pushed = await receivePush(new Request("http://localhost/api/webhooks/a2a/x", { method: "POST" }), { params: Promise.resolve({ registrationId: "x" }) });
    expect([pushed.status, pushed.headers.get("Retry-After")]).toEqual([429, "13"]);
    limits.check = async () => undefined;
    expect((await GET(new Request("http://localhost/api/tasks"), {})).headers.get("Retry-After")).toBeNull();
  });
  it("protects every application route and leaves the independent authenticated webhook plane intact", () => {
    const walk = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(directory, entry.name)) : entry.name === "route.ts" ? [join(directory, entry.name)] : []);
    for (const nativePath of walk("src/app/api")) {
      const source = readFileSync(nativePath, "utf8");
      const path = nativePath.replaceAll("\\", "/");
      if (path.includes("/webhooks/")) {
        // Called by programs, without a session: POST only, and each passes the request to the one function that proves where it came from.
        const proves = path.includes("/webhooks/channels/") ? "receiveChannelRequest" : "receivePush";
        expect(source, path).toMatch(new RegExp(`import \\{ ${proves} \\} from "@/server/runtime/[\\s\\S]*await ${proves}\\(`));
        expect(source, path).not.toMatch(/cookie|export (async )?function (GET|DELETE|PUT|PATCH)|export const (GET|POST|DELETE|PUT|PATCH)/);
        continue;
      }
      if (path.endsWith("auth/login/route.ts") || path.endsWith("auth/callback/route.ts")) continue;
      if (path.includes("/api/health/")) {
        // Public probes: GET only, reading nothing from the request, and importing nothing but the readiness check.
        expect(source, path).toMatch(/export (async )?function GET\(\)/);
        expect(source, path).not.toMatch(/export (async )?function (POST|DELETE|PUT|PATCH)|export const (POST|DELETE|PUT|PATCH)/);
        for (const [, module] of source.matchAll(/from "([^"]+)"/g)) expect(module, path).toBe("@/server/runtime/health");
        continue;
      }
      if (path.endsWith("/api/metrics/route.ts")) {
        // Scraper endpoint: GET only, guarded by its own bearer token, importing nothing but the metrics module.
        expect(source, path).toMatch(/export (async )?function GET\(request: Request\)/);
        expect(source, path).not.toMatch(/export (async )?function (POST|DELETE|PUT|PATCH)|export const (POST|DELETE|PUT|PATCH)/);
        for (const [, module] of source.matchAll(/from "([^"]+)"/g)) expect(module, path).toBe("@/server/runtime/metrics");
        continue;
      }
      // Every handler names how people reach it, and only AG-UI has a way in of its own.
      const surfaces = [...source.matchAll(/^export const \w+ = authenticatedRoute\([\s\S]*?, "([\w-]+)"\);$/gm)].map(([, surface]) => surface);
      expect(surfaces.length, path).toBe(source.match(/^export const (GET|POST|DELETE|PUT|PATCH) = /gm)?.length);
      expect(new Set(surfaces), path).toEqual(new Set([path.endsWith("/ag-ui/route.ts") ? "ag-ui" : "web"]));
      expect(source, path).not.toMatch(/export async function (GET|POST|DELETE|PUT|PATCH)/);
    }
  });
});
