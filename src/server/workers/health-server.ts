import { createServer, type Server } from "node:http";

import { cachedReadiness, type Readiness } from "../runtime/health";
import { metricsResponse } from "../runtime/metrics";
import { stalledLoops } from "../runtime/worker-report";

export type WorkerHealthOptions = {
  readiness?: () => Promise<Readiness>;
  stalled?: () => string[];
  metrics?: (authorization: string | undefined) => Promise<{ status: number; body: string; contentType: string }>;
};

/**
 * The worker's health listener, the counterpart of the web process's /api/health routes. It answers two GET paths and
 * nothing else, with fixed shapes and no error text:
 * - /health/live: 200 while every periodic loop keeps starting passes; 503 naming the loops that stopped, so an orchestrator
 *   restarts a worker that is running but no longer working. Task streams are not counted: one can legitimately last hours.
 * - /health/ready: the same configuration, database and schema checks as the web process.
 * - /metrics: Prometheus metrics; open on this internal port unless A2A_METRICS_TOKEN is set, then a bearer token is required.
 */
export function createWorkerHealthServer(options: WorkerHealthOptions = {}): Server {
  const readiness = options.readiness ?? (() => cachedReadiness());
  const stalled = options.stalled ?? (() => stalledLoops());
  const metrics = options.metrics ?? ((authorization: string | undefined) => metricsResponse("worker", authorization));
  return createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify(body));
    };
    const path = new URL(request.url ?? "/", "http://worker").pathname;
    if (request.method !== "GET" && request.method !== "HEAD") return send(405, { error: { message: "Method not allowed." } });
    if (path === "/health/live") {
      const loops = stalled();
      return send(loops.length ? 503 : 200, loops.length ? { status: "stalled", stalledLoops: loops } : { status: "ok" });
    }
    if (path === "/health/ready") {
      void readiness().then((result) => send(result.status === "ready" ? 200 : 503, result),
        () => send(503, { status: "not_ready" }));
      return;
    }
    if (path === "/metrics") {
      void metrics(request.headers.authorization).then((result) => {
        response.writeHead(result.status, { "Content-Type": result.contentType, "Cache-Control": "no-store" });
        response.end(request.method === "HEAD" ? undefined : result.body);
      }, () => send(500, { error: { message: "Metrics unavailable." } }));
      return;
    }
    return send(404, { error: { message: "Not found." } });
  });
}

/**
 * Starts the listener when A2A_WORKER_HEALTH_PORT is set (the worker container image sets 3030), on
 * A2A_WORKER_HEALTH_HOST (default 127.0.0.1). Returns a function that closes it, or undefined when it is off.
 */
export async function startWorkerHealthServer(environment: Readonly<Record<string, string | undefined>> = process.env) {
  const raw = environment.A2A_WORKER_HEALTH_PORT?.trim();
  if (!raw) return undefined;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid A2A_WORKER_HEALTH_PORT: use a port from 1 to 65535.");
  const host = environment.A2A_WORKER_HEALTH_HOST?.trim() || "127.0.0.1";
  const server = createWorkerHealthServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
  console.info(`[agent-taskbay] Worker health on http://${host.includes(":") ? `[${host}]` : host}:${port}/health/live, /health/ready and /metrics`);
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}
