import type { MikroORM } from "@mikro-orm/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolvePrincipal } from "./identity";

const oidc = { A2A_AUTH_MODE: "oidc", A2A_OIDC_ISSUER: "https://idp.test", A2A_OIDC_CLIENT_ID: "client", A2A_OIDC_CLIENT_SECRET: "secret",
  A2A_OIDC_CLIENT_AUTH: "", A2A_AUTH_SESSION_SECONDS: "", A2A_AUTH_ORIGIN: "https://console.test", A2A_AUTH_ORGANIZATION_SLUG: "local", A2A_AUTH_FLOW_KEY: "ab".repeat(32) };
let log: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  log = []; vi.spyOn(console, "error").mockImplementation((line: string) => { log.push(line); });
  for (const [name, value] of Object.entries(oidc)) vi.stubEnv(name, value);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const failingDatabase = (code: string) => ({ em: { fork() { throw Object.assign(new Error("private-host refused private-user"), { name: "DriverException", code }); } } }) as unknown as MikroORM;

describe("nobody can be identified", () => {
  it("is in the log once a minute for each cause, so that a later outage is not silent", async () => {
    const ask = (code: string) => expect(resolvePrincipal("a".repeat(43), failingDatabase(code))).rejects.toThrow();
    await ask("ECONNREFUSED"); await ask("ECONNREFUSED"); await ask("28P01"); await ask("ECONNREFUSED");
    const line = (code: string) => `[agent-taskbay] identity service unavailable: DriverException/${code}`;
    expect(log).toEqual([line("ECONNREFUSED"), line("28P01")]);
    vi.advanceTimersByTime(60_000);
    await ask("ECONNREFUSED");
    expect(log).toEqual([line("ECONNREFUSED"), line("28P01"), line("ECONNREFUSED")]);
  });
  it("names the wrong setting, never its value", async () => {
    vi.stubEnv("A2A_AUTH_FLOW_KEY", "private-value");
    await expect(resolvePrincipal()).rejects.toThrow();
    expect(log).toHaveLength(1); expect(log[0]).toContain("A2A_AUTH_FLOW_KEY"); expect(log[0]).not.toContain("private-value");
  });
});
