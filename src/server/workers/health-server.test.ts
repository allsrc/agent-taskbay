import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { createWorkerHealthServer, startWorkerHealthServer } from "./health-server";
import { endHeartbeat, heartbeat, stalledLoops } from "../runtime/worker-report";

const servers: { close(): void }[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); });

async function listen(options: Parameters<typeof createWorkerHealthServer>[0]) {
  const server = createWorkerHealthServer(options);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return (path: string, method = "GET", headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers });
}

describe("loop heartbeats", () => {
  it("reports a loop that has not started a pass within its allowed gap, and forgets a stopped one", () => {
    heartbeat("test-a", 1000, 10_000);
    heartbeat("test-b", 60_000, 10_000);
    expect(stalledLoops(10_900).filter((label) => label.startsWith("test-"))).toEqual([]);
    expect(stalledLoops(11_001).filter((label) => label.startsWith("test-"))).toEqual(["test-a"]);
    heartbeat("test-a", 1000, 11_000);
    expect(stalledLoops(11_500).filter((label) => label.startsWith("test-"))).toEqual([]);
    endHeartbeat("test-a"); endHeartbeat("test-b");
    expect(stalledLoops(1e12).filter((label) => label.startsWith("test-"))).toEqual([]);
  });
});

describe("worker health listener", () => {
  it("answers live while loops run and 503 with the stalled loops", async () => {
    let stalled: string[] = [];
    const get = await listen({ stalled: () => stalled, readiness: async () => ({ status: "ready", checks: { configuration: "ok", database: "ok", schema: "ok", artifacts: "ok" } }) });
    let response = await get("/health/live");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    stalled = ["commands"];
    response = await get("/health/live");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: "stalled", stalledLoops: ["commands"] });
  });
  it("answers ready with the shared readiness checks", async () => {
    let ready = true;
    const get = await listen({ stalled: () => [], readiness: async () => ready
      ? { status: "ready", checks: { configuration: "ok", database: "ok", schema: "ok", artifacts: "ok" } }
      : { status: "not_ready", checks: { configuration: "ok", database: "failed", schema: "unknown", artifacts: "ok" } } });
    expect((await get("/health/ready")).status).toBe(200);
    ready = false;
    const response = await get("/health/ready");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "not_ready", checks: { database: "failed" } });
  });
  it("answers nothing else", async () => {
    const get = await listen({ stalled: () => [], readiness: async () => { throw new Error("secret detail"); } });
    expect((await get("/")).status).toBe(404);
    expect((await get("/health/live", "POST")).status).toBe(405);
    const failed = await get("/health/ready");
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret");
  });
  it("serves metrics and passes the authorization header through", async () => {
    let seen: string | undefined = "unset";
    const get = await listen({ stalled: () => [], metrics: async (authorization) => {
      seen = authorization;
      return authorization === "Bearer ok" ? { status: 200, body: "taskbay_ready 1\n", contentType: "text/plain; version=0.0.4; charset=utf-8" }
        : { status: 401, body: "{}", contentType: "application/json" };
    } });
    const response = await get("/metrics", "GET", { Authorization: "Bearer ok" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("version=0.0.4");
    expect(await response.text()).toBe("taskbay_ready 1\n");
    expect(seen).toBe("Bearer ok");
    expect((await get("/metrics")).status).toBe(401);
    expect(seen).toBeUndefined();
  });
  it("is off unless a port is set, and rejects an invalid port", async () => {
    expect(await startWorkerHealthServer({})).toBeUndefined();
    await expect(startWorkerHealthServer({ A2A_WORKER_HEALTH_PORT: "70000" })).rejects.toThrow("Invalid A2A_WORKER_HEALTH_PORT");
    await expect(startWorkerHealthServer({ A2A_WORKER_HEALTH_PORT: "0" })).rejects.toThrow("Invalid A2A_WORKER_HEALTH_PORT");
  });
});
