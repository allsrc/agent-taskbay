import { DatabaseOpenError } from "../adapters/db/pglite-guard";

type Beat = { at: number; maxGapMs: number };
type Report = { lastCause: Map<string, string>; retries: Map<string, number>; beats: Map<string, Beat>; refused: Map<string, number> };
// One per process. Next.js loads this module once for the loops and once more for the metrics route, and both must see the same loops.
const { lastCause, retries, beats, refused } = (globalThis as typeof globalThis & { __agentTaskbayWorkerReport?: Report }).__agentTaskbayWorkerReport ??=
  { lastCause: new Map(), retries: new Map(), beats: new Map(), refused: new Map() };

/**
 * A worker could not reach the database and will try again. Say why, but only when the reason changes, so a database that
 * stays down is one explanation, not one line per tick. Only our own refusals are quoted; other errors are named, never
 * quoted, because a driver message can carry connection details.
 */
export function reportRetry(label: string, error: unknown): void {
  retries.set(label, (retries.get(label) ?? 0) + 1);
  const cause = error instanceof DatabaseOpenError ? error.message : error instanceof Error ? error.name : "Error";
  if (lastCause.get(label) === cause) return;
  lastCause.set(label, cause);
  console.error(`${label} could not access durable state; will retry. ${cause}`);
}

/**
 * Something of our own went wrong with one piece of work, which is tried again or given up. The log gets the kind of the error and the place in the
 * code, and never its message, which can hold what somebody wrote, an address or the details of a connection.
 */
export function reportFault(what: string, error: unknown): void {
  const place = error instanceof Error ? /^\s*at .*$/m.exec(error.stack?.slice(error.stack.indexOf(error.message) + error.message.length) ?? "")?.[0].trim() : undefined;
  console.error(`[agent-taskbay] ${what} failed in Taskbay itself: ${error instanceof Error ? error.name : "Error"}${place ? ` ${place}` : ""}`);
}

/** A loop has started another pass. The worker health check reports a loop whose last pass started more than `maxGapMs` ago. */
export function heartbeat(label: string, maxGapMs = 5 * 60_000, now = Date.now()): void {
  beats.set(label, { at: now, maxGapMs });
}

/** A loop that stopped on purpose is not stalled. */
export function endHeartbeat(label: string): void {
  beats.delete(label);
}

/** Loops that have not started a pass within their allowed gap, by label. */
export function stalledLoops(now = Date.now()): string[] {
  return [...beats].filter(([, beat]) => now - beat.at > beat.maxGapMs).map(([label]) => label).sort();
}

/** Every running loop's last pass, for metrics. */
export function loopHeartbeats(): { label: string; at: number; maxGapMs: number }[] {
  return [...beats].map(([label, beat]) => ({ label, ...beat })).sort((a, b) => a.label.localeCompare(b.label));
}

/** A request to the address of a channel did not prove that the platform sent it. Nothing is stored about it, so only this number shows a flood. */
export function reportRefusedRequest(kind: string): void {
  refused.set(kind, (refused.get(kind) ?? 0) + 1);
}

/** Such requests since this process started, for one kind of channel. */
export const refusedRequests = (kind: string): number => refused.get(kind) ?? 0;

/** Retries reported since this process started, by label. */
export function retryTotals(): [string, number][] {
  return [...retries].sort(([a], [b]) => a.localeCompare(b));
}
