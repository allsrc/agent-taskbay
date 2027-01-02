import { timingSafeEqual } from "node:crypto";

import type { MikroORM } from "@mikro-orm/core";

import packageJson from "../../../package.json";
import { getDatabaseOrm } from "../adapters/db/orm";
import { DB_SCHEMA_VERSION } from "../adapters/db/schema-version";
import { channelsAllowed, personalKinds } from "./channels/config";
import { loopHeartbeats, refusedRequests, retryTotals } from "./worker-report";
import { cachedReadiness, type Readiness } from "./health";

export type Sample = { labels?: Record<string, string>; value: number };
export type MetricFamily = { name: string; help: string; type: "gauge" | "counter"; samples: Sample[] };

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const escapeLabel = (value: string) => value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\"", "\\\"");
const escapeHelp = (value: string) => value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");
const formatValue = (value: number) => Number.isNaN(value) ? "NaN" : value === Infinity ? "+Inf" : value === -Infinity ? "-Inf" : String(value);

/** Prometheus text exposition format 0.0.4. */
export function renderPrometheus(families: readonly MetricFamily[]): string {
  const lines: string[] = [];
  for (const family of families) {
    if (!NAME.test(family.name)) throw new Error(`Invalid metric name: ${family.name}`);
    lines.push(`# HELP ${family.name} ${escapeHelp(family.help)}`, `# TYPE ${family.name} ${family.type}`);
    for (const sample of family.samples) {
      const labels = Object.entries(sample.labels ?? {});
      const rendered = labels.length ? `{${labels.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(",")}}` : "";
      lines.push(`${family.name}${rendered} ${formatValue(sample.value)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export const PROMETHEUS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

export type MetricsAccess = "allowed" | "unauthorized" | "disabled";

/**
 * Who may read metrics. With A2A_METRICS_TOKEN set, a request must send `Authorization: Bearer <token>`. Without it the web
 * endpoint is off (it shares the public listener), while the worker's endpoint is open: it listens on the worker's health
 * port, which is not exposed outside the cluster or host.
 */
export function metricsAccess(listener: "web" | "worker", authorization: string | null | undefined,
  environment: Readonly<Record<string, string | undefined>> = process.env): MetricsAccess {
  const token = environment.A2A_METRICS_TOKEN?.trim();
  if (!token) return listener === "web" ? "disabled" : "allowed";
  if (token.length < 32) throw new Error("A2A_METRICS_TOKEN must be at least 32 characters.");
  const match = /^Bearer\s+(.+)$/i.exec(authorization?.trim() ?? "");
  if (!match) return "unauthorized";
  const given = Buffer.from(match[1].trim());
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected) ? "allowed" : "unauthorized";
}

export function processFamilies(process_: NodeJS.Process = process, startedAtMs = Date.now() - process.uptime() * 1000): MetricFamily[] {
  const memory = process_.memoryUsage();
  return [
    { name: "taskbay_build_info", help: "Release and database schema version of this process; always 1.", type: "gauge",
      samples: [{ labels: { version: packageJson.version, schema: String(DB_SCHEMA_VERSION) }, value: 1 }] },
    { name: "taskbay_process_start_time_seconds", help: "When this process started, in Unix seconds.", type: "gauge",
      samples: [{ value: Math.round(startedAtMs / 1000) }] },
    { name: "taskbay_process_resident_memory_bytes", help: "Resident set size.", type: "gauge", samples: [{ value: memory.rss }] },
    { name: "taskbay_nodejs_heap_used_bytes", help: "V8 heap in use.", type: "gauge", samples: [{ value: memory.heapUsed }] },
  ];
}

export function loopFamilies(now = Date.now()): MetricFamily[] {
  const beats = loopHeartbeats();
  const retries = retryTotals();
  return [
    { name: "taskbay_worker_loop_last_pass_age_seconds", help: "Seconds since each periodic loop in this process started its last pass.", type: "gauge",
      samples: beats.map((beat) => ({ labels: { loop: beat.label }, value: Math.max(0, (now - beat.at) / 1000) })) },
    { name: "taskbay_worker_loop_stalled", help: "1 when a loop has not started a pass within its allowed gap; the worker liveness check fails on it.", type: "gauge",
      samples: beats.map((beat) => ({ labels: { loop: beat.label }, value: now - beat.at > beat.maxGapMs ? 1 : 0 })) },
    { name: "taskbay_worker_retries_total", help: "Passes that could not reach durable state and will be retried, by loop.", type: "counter",
      samples: retries.map(([loop, value]) => ({ labels: { loop }, value })) },
  ];
}

/** Only the kinds of channel that a platform calls. */
export function channelFamilies(): MetricFamily[] {
  return [{ name: "taskbay_channel_requests_refused_total", help: "Requests to the address of a channel that did not prove that the platform sent them, or came while the channel takes no presses, by kind.", type: "counter",
    samples: ["slack", "teams"].map((kind) => ({ labels: { kind }, value: refusedRequests(kind) })) }];
}

export function readinessFamilies(readiness: Readiness): MetricFamily[] {
  return [
    { name: "taskbay_ready", help: "1 when this process passes its readiness check.", type: "gauge", samples: [{ value: readiness.status === "ready" ? 1 : 0 }] },
    { name: "taskbay_readiness_check", help: "1 for each readiness check that passes.", type: "gauge",
      samples: (Object.entries(readiness.checks) as [string, string][]).map(([check, result]) => ({ labels: { check }, value: result === "ok" ? 1 : 0 })) },
  ];
}

/** Rows each table may hold by status. Every status is reported, zero included, so a series never disappears. */
const STATUS_TABLES = [
  { metric: "taskbay_commands", table: "task_commands", help: "Sends and cancels by status.",
    statuses: ["pending", "dispatching", "succeeded", "failed", "uncertain", "rejected"] },
  { metric: "taskbay_outbox_messages", table: "outbox_messages", help: "Outbox messages by status.",
    statuses: ["pending", "processing", "processed", "failed"] },
  { metric: "taskbay_decision_requests", table: "decision_requests", help: "Approval requests by status.",
    statuses: ["pending", "approved", "rejected", "changes_requested", "expired", "superseded"] },
  { metric: "taskbay_decision_executions", table: "decision_executions", help: "Approved actions being carried out, by status.",
    statuses: ["pending", "dispatching", "succeeded", "failed", "uncertain"] },
] as const;

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

/**
 * Work-queue gauges read from the database. They count across the whole deployment, carry no organization, agent or user
 * labels, and are the same from every process; aggregate them with max(), not sum().
 */
export async function databaseFamilies(query: Query, now = Date.now()): Promise<MetricFamily[]> {
  const families: MetricFamily[] = [];
  for (const spec of STATUS_TABLES) {
    const rows = await query(`select status, count(*)::int as n from ${spec.table} group by status`);
    const counts = new Map(rows.map((row) => [String(row.status), Number(row.n)]));
    const statuses = [...new Set<string>([...spec.statuses, ...counts.keys()])];
    families.push({ name: `${spec.metric}`, help: spec.help, type: "gauge",
      samples: statuses.map((status) => ({ labels: { status }, value: counts.get(status) ?? 0 })) });
  }
  const oldest = async (sql: string) => {
    const [row] = await query(sql);
    const at = row?.at ? new Date(row.at as string | Date).getTime() : undefined;
    return at === undefined || Number.isNaN(at) ? 0 : Math.max(0, (now - at) / 1000);
  };
  // The same rows a worker with a free slot would take.
  const [streams] = await query(`select count(*)::int as n from task_subscriptions
    where (status = 'pending' and available_at <= now()) or (status = 'streaming' and lease_until <= now())`);
  families.push(
    { name: "taskbay_streams_waiting", help: "Task streams that are due and that no worker has opened; stays above 0 while every stream slot is taken.", type: "gauge",
      samples: [{ value: Number(streams?.n ?? 0) }] },
    { name: "taskbay_oldest_pending_command_age_seconds", help: "Age of the oldest send or cancel not yet dispatched; 0 when none waits.", type: "gauge",
      samples: [{ value: await oldest("select min(created_at) as at from task_commands where status in ('pending', 'dispatching')") }] },
    { name: "taskbay_oldest_pending_outbox_age_seconds", help: "How long the oldest due outbox message has waited; 0 when none waits.", type: "gauge",
      samples: [{ value: await oldest("select min(available_at) as at from outbox_messages where status in ('pending', 'processing') and available_at <= now()") }] },
  );
  return families;
}

const MESSAGE_STATUSES = ["pending", "sending", "sent", "failed", "skipped"] as const;
/** How Slack, Teams and email are doing, by kind. Only for the kinds that the operator opened, so an installation without them asks nothing. */
export async function channelDatabaseFamilies(query: Query, kinds: readonly string[], now = Date.now()): Promise<MetricFamily[]> {
  if (!kinds.length) return [];
  const states = await query("select kind, bool_and(state in ('on', 'closing')) as works from channels where state <> 'off' group by kind");
  const counted = await query("select c.kind, d.status, count(*)::int as n from channel_deliveries d join channels c on c.id = d.channel_id group by c.kind, d.status");
  const oldest = await query("select c.kind, min(d.available_at) as at from channel_deliveries d join channels c on c.id = d.channel_id where d.status in ('pending', 'sending') and d.available_at <= now() and c.state <> 'off' group by c.kind");
  const find = (rows: Record<string, unknown>[], kind: string) => rows.find((row) => row.kind === kind);
  return [
    { name: "taskbay_channel_up", help: "1 while messages go out through a kind of channel, 0 while they wait because it is checked, does not answer or needs a repair. Missing while it is off.", type: "gauge",
      samples: kinds.flatMap((kind) => { const row = find(states, kind); return row ? [{ labels: { kind }, value: row.works ? 1 : 0 }] : []; }) },
    { name: "taskbay_channel_deliveries", help: "Messages to people outside Taskbay in the last 90 days, by kind of channel and status.", type: "gauge",
      samples: kinds.flatMap((kind) => MESSAGE_STATUSES.map((status) => ({ labels: { kind, status }, value: Number(counted.find((row) => row.kind === kind && row.status === status)?.n ?? 0) }))) },
    { name: "taskbay_channel_oldest_waiting_seconds", help: "How long the oldest due message or change of a card has waited, by kind of channel; 0 when none waits.", type: "gauge",
      samples: kinds.map((kind) => { const at = find(oldest, kind)?.at; return { labels: { kind }, value: at ? Math.max(0, (now - new Date(at as string | Date).getTime()) / 1000) : 0 }; }) },
  ];
}

export function ormQuery(orm: MikroORM): Query {
  return async (sql) => (await orm.em.getConnection().execute(sql)) as Record<string, unknown>[];
}

export type CollectOptions = {
  readiness?: () => Promise<Readiness>;
  query?: () => Promise<Query>;
  now?: number;
  /** The kinds of channel that reach people and that the operator opened. */
  channels?: readonly string[];
  timeoutMs?: number;
  log?: (message: string) => void;
};

/**
 * Everything this process reports. The database gauges are skipped, and taskbay_database_scrape_ok reads 0, when the database
 * does not answer in time or the schema is not the one this release needs; the reason goes to the log, never the response.
 */
export async function collectMetrics(options: CollectOptions = {}): Promise<string> {
  const now = options.now ?? Date.now();
  const log = options.log ?? ((message: string) => console.warn(`[agent-taskbay] metrics: ${message}`));
  const readiness = await (options.readiness ?? (() => cachedReadiness()))();
  const families = [...processFamilies(), ...readinessFamilies(readiness), ...loopFamilies(now), ...channelFamilies()];
  let scraped = 0;
  if (readiness.checks.database === "ok" && readiness.checks.schema === "ok") {
    let timer: NodeJS.Timeout | undefined;
    try {
      const query = await (options.query ?? (async () => ormQuery(await getDatabaseOrm())))();
      const ms = options.timeoutMs ?? 3000;
      families.push(...await Promise.race([
        databaseFamilies(query, now).then(async (found) => [...found, ...await channelDatabaseFamilies(query, options.channels ?? personalKinds(channelsAllowed()), now)]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); }),
      ]));
      scraped = 1;
    } catch (error) {
      log(`database gauges skipped: ${error instanceof Error ? error.name : "Error"}`);
    } finally {
      clearTimeout(timer);
    }
  }
  families.push({ name: "taskbay_database_scrape_ok", help: "1 when the database gauges in this response were read.", type: "gauge", samples: [{ value: scraped }] });
  return renderPrometheus(families);
}

type MetricsGlobal = typeof globalThis & { __agentTaskbayMetrics?: { at: number; body: Promise<string> } };
const metricsGlobal = globalThis as MetricsGlobal;

/** At most one collection every five seconds per process, however many scrapers or replicas ask. */
export function cachedMetrics(now = Date.now(), maxAgeMs = 5000, collect: () => Promise<string> = () => collectMetrics()): Promise<string> {
  const cached = metricsGlobal.__agentTaskbayMetrics;
  if (cached && now - cached.at < maxAgeMs) return cached.body;
  const body = collect();
  metricsGlobal.__agentTaskbayMetrics = { at: now, body };
  body.catch(() => { if (metricsGlobal.__agentTaskbayMetrics?.body === body) delete metricsGlobal.__agentTaskbayMetrics; });
  return body;
}

/** The HTTP answer for either listener. */
export async function metricsResponse(listener: "web" | "worker", authorization: string | null | undefined): Promise<{ status: number; body: string; contentType: string }> {
  const access = metricsAccess(listener, authorization);
  if (access === "disabled") return { status: 404, body: JSON.stringify({ error: { message: "Not found." } }), contentType: "application/json" };
  if (access === "unauthorized") return { status: 401, body: JSON.stringify({ error: { message: "Unauthorized." } }), contentType: "application/json" };
  return { status: 200, body: await cachedMetrics(), contentType: PROMETHEUS_CONTENT_TYPE };
}
