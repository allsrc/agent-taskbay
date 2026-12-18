import { DatabaseOpenError } from "../adapters/db/pglite-guard";

const lastCause = new Map<string, string>();

/**
 * A worker could not reach the database and will try again. Say why, but only when the reason changes, so a database that
 * stays down is one explanation, not one line per tick. Only our own refusals are quoted; other errors are named, never
 * quoted, because a driver message can carry connection details.
 */
export function reportRetry(label: string, error: unknown): void {
  const cause = error instanceof DatabaseOpenError ? error.message : error instanceof Error ? error.name : "Error";
  if (lastCause.get(label) === cause) return;
  lastCause.set(label, cause);
  console.error(`${label} could not access durable state; will retry. ${cause}`);
}

type Beat = { at: number; maxGapMs: number };
const beats = new Map<string, Beat>();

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
