import { afterEach, describe, expect, it, vi } from "vitest";

import { endHeartbeat, heartbeat, reportRefusedRequest, reportRetry } from "./worker-report";
import { cachedMetrics, channelFamilies, collectMetrics, databaseFamilies, loopFamilies, metricsAccess, renderPrometheus } from "./metrics";

const TOKEN = "t".repeat(40);
const ready = async () => ({ status: "ready" as const, checks: { configuration: "ok" as const, database: "ok" as const, schema: "ok" as const, artifacts: "ok" as const } });

afterEach(() => { endHeartbeat("metrics-test"); });

describe("Prometheus rendering", () => {
  it("writes HELP, TYPE and escaped labels", () => {
    const text = renderPrometheus([{ name: "taskbay_x", help: "Line\nbreak", type: "gauge",
      samples: [{ value: 1 }, { labels: { loop: "a \"b\"\\c" }, value: 2.5 }, { labels: { k: "v" }, value: Infinity }] }]);
    expect(text).toBe([
      "# HELP taskbay_x Line\\nbreak", "# TYPE taskbay_x gauge", "taskbay_x 1",
      "taskbay_x{loop=\"a \\\"b\\\"\\\\c\"} 2.5", "taskbay_x{k=\"v\"} +Inf", "",
    ].join("\n"));
  });
  it("refuses an invalid metric name", () => {
    expect(() => renderPrometheus([{ name: "bad-name", help: "", type: "gauge", samples: [] }])).toThrow("Invalid metric name");
  });
});

describe("metrics access", () => {
  it("keeps the web endpoint off and the worker endpoint open without a token", () => {
    expect(metricsAccess("web", null, {})).toBe("disabled");
    expect(metricsAccess("worker", undefined, {})).toBe("allowed");
  });
  it("requires the bearer token on both listeners once it is set", () => {
    const environment = { A2A_METRICS_TOKEN: TOKEN };
    for (const listener of ["web", "worker"] as const) {
      expect(metricsAccess(listener, `Bearer ${TOKEN}`, environment)).toBe("allowed");
      expect(metricsAccess(listener, `bearer ${TOKEN}`, environment)).toBe("allowed");
      expect(metricsAccess(listener, `Bearer ${TOKEN}x`, environment)).toBe("unauthorized");
      expect(metricsAccess(listener, TOKEN, environment)).toBe("unauthorized");
      expect(metricsAccess(listener, null, environment)).toBe("unauthorized");
    }
  });
  it("refuses a short token", () => {
    expect(() => metricsAccess("web", "Bearer short", { A2A_METRICS_TOKEN: "short" })).toThrow("at least 32 characters");
  });
});

describe("loop metrics", () => {
  it("reports pass age, stalls and retries per loop", () => {
    heartbeat("metrics-test", 1000, 10_000);
    reportRetry("metrics-test", new Error("x"));
    reportRetry("metrics-test", new Error("x"));
    const families = Object.fromEntries(loopFamilies(12_000).map((family) => [family.name, family.samples]));
    expect(families.taskbay_worker_loop_last_pass_age_seconds).toContainEqual({ labels: { loop: "metrics-test" }, value: 2 });
    expect(families.taskbay_worker_loop_stalled).toContainEqual({ labels: { loop: "metrics-test" }, value: 1 });
    expect(families.taskbay_worker_retries_total).toContainEqual({ labels: { loop: "metrics-test" }, value: 2 });
  });
});

describe("channel metrics", () => {
  it("counts the requests that proved nothing, zero included", async () => {
    const counted = () => channelFamilies()[0]!.samples.map(({ labels, value }) => [labels?.kind, value]);
    expect(counted()).toEqual([["slack", 0], ["teams", 0]]);
    reportRefusedRequest("slack"); reportRefusedRequest("slack");
    expect(counted()).toEqual([["slack", 2], ["teams", 0]]);
    expect(await collectMetrics({ readiness: ready, query: async () => async () => [] })).toContain('taskbay_channel_requests_refused_total{kind="slack"} 2');
  });
});

describe("a web process that runs the loops itself", () => {
  it("reports them although the metrics route has its own copy of the module", async () => {
    vi.resetModules();
    const loops = await import("./worker-report");
    expect(loops.heartbeat).not.toBe(heartbeat);
    loops.heartbeat("metrics-test", 1000, 10_000);
    expect(loopFamilies(10_500)[0]!.samples).toContainEqual({ labels: { loop: "metrics-test" }, value: 0.5 });
  });
});

describe("database gauges", () => {
  it("reports every known status, zero included, and the oldest waiting work", async () => {
    const now = Date.parse("2026-01-01T00:01:40Z");
    const families = await databaseFamilies(async (sql) => {
      if (sql.includes("from task_commands group by")) return [{ status: "pending", n: 3 }, { status: "succeeded", n: 7 }];
      if (sql.includes("min(created_at)")) return [{ at: "2026-01-01T00:00:00Z" }];
      if (sql.includes("min(available_at)")) return [{ at: null }];
      if (sql.includes("from task_subscriptions")) return [{ n: 5 }];
      return [];
    }, now);
    const byName = Object.fromEntries(families.map((family) => [family.name, family.samples]));
    expect(byName.taskbay_commands).toContainEqual({ labels: { status: "pending" }, value: 3 });
    expect(byName.taskbay_commands).toContainEqual({ labels: { status: "uncertain" }, value: 0 });
    expect(byName.taskbay_decision_requests).toHaveLength(6);
    expect(byName.taskbay_oldest_pending_command_age_seconds).toEqual([{ value: 100 }]);
    expect(byName.taskbay_streams_waiting).toEqual([{ value: 5 }]);
    expect(byName.taskbay_oldest_pending_outbox_age_seconds).toEqual([{ value: 0 }]);
  });
});

describe("collection", () => {
  it("includes database gauges when the database is ready", async () => {
    const text = await collectMetrics({ readiness: ready, query: async () => async () => [] });
    expect(text).toContain("taskbay_ready 1");
    expect(text).toMatch(/taskbay_build_info\{version="[^"]+",schema="\d+"\} 1/);
    expect(text).toContain("taskbay_commands{status=\"pending\"} 0");
    expect(text).toContain("taskbay_database_scrape_ok 1");
  });
  it("asks about channels only where the operator allows one that reaches people", async () => {
    const asked = async (channels?: string[]) => { const queries: string[] = []; await collectMetrics({ readiness: ready, channels, query: async () => async (sql) => { queries.push(sql); return []; } }); return queries.filter((sql) => sql.includes("channel")).length; };
    vi.stubEnv("A2A_CHANNELS", "");
    try { expect([await asked(), await asked(["slack"])]).toEqual([0, 3]); } finally { vi.unstubAllEnvs(); }
  });
  it("skips database gauges, without error text, when the database fails or is not ready", async () => {
    const logs: string[] = [];
    const failing = await collectMetrics({ readiness: ready, log: (message) => logs.push(message),
      query: async () => async () => { throw new Error("password=hunter2"); } });
    expect(failing).toContain("taskbay_database_scrape_ok 0");
    expect(failing).not.toContain("hunter2");
    expect(logs.join(" ")).not.toContain("hunter2");
    const notReady = await collectMetrics({ readiness: async () => ({ status: "not_ready", checks: { configuration: "ok", database: "failed", schema: "unknown", artifacts: "ok" } }),
      query: async () => { throw new Error("should not query"); } });
    expect(notReady).toContain("taskbay_ready 0");
    expect(notReady).toContain("taskbay_readiness_check{check=\"database\"} 0");
    expect(notReady).not.toContain("taskbay_commands");
  });
  it("gives up on a database that does not answer in time", async () => {
    const text = await collectMetrics({ readiness: ready, timeoutMs: 20, log: () => undefined,
      query: async () => () => new Promise(() => undefined) });
    expect(text).toContain("taskbay_database_scrape_ok 0");
  });
  it("collects at most once per interval", async () => {
    let calls = 0;
    const collect = async () => `body ${++calls}`;
    expect(await cachedMetrics(1_000_000, 5000, collect)).toBe("body 1");
    expect(await cachedMetrics(1_004_000, 5000, collect)).toBe("body 1");
    expect(await cachedMetrics(1_006_000, 5000, collect)).toBe("body 2");
  });
});
