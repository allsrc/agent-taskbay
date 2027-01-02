import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loopHeartbeats, retryTotals } from "../runtime/worker-report";
import { startPassLoop, startPoolLoop } from "./pool-loop";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const beats = () => loopHeartbeats().map((beat) => beat.label);

/** Advances in steps of 50 ms and records when the counter moved. */
async function moments(count: () => number, ms: number) {
  const at: number[] = [];
  for (let time = 0, seen = count(); time < ms; ) {
    await vi.advanceTimersByTimeAsync(50); time += 50;
    if (count() !== seen) { seen = count(); at.push(time); }
  }
  return at;
}

describe("the wait between passes", () => {
  it("doubles while there is nothing to do, stays at its maximum and starts over after work", async () => {
    let passes = 0, work = false;
    const stop = startPassLoop({ label: "test-pass", name: "Test pass", idleMs: { min: 250, max: 1000 }, pass: async () => { passes++; const found = work; work = false; return found; } });
    expect(await moments(() => passes, 4000)).toEqual([250, 750, 1750, 2750, 3750]);
    work = true;
    expect(await moments(() => passes, 2000)).toEqual([750, 1000, 1250, 1750]);
    await stop();
    const stopped = passes;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(passes).toBe(stopped);
  });

  it("goes on after a failed pass, counts it, and has a heartbeat only while it runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let passes = 0;
    const stop = startPassLoop({ label: "test-fail", name: "Test failure", idleMs: { min: 250, max: 250 }, pass: async () => { passes++; throw new Error("database"); } });
    await vi.advanceTimersByTimeAsync(500);
    expect(passes).toBe(3);
    expect(Object.fromEntries(retryTotals())["Test failure"]).toBe(3);
    expect(beats()).toContain("test-fail");
    await stop();
    expect(beats()).not.toContain("test-fail");
  });
});

describe("a pool with one poller", () => {
  it("makes one claim per tick however many slots it has", async () => {
    let claims = 0;
    const stop = startPoolLoop({ label: "test-pool", name: "Test pool", size: 32, idleMs: { min: 250, max: 250 }, create: () => ({ runOne: async () => { claims++; return false; } }) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(claims).toBe(9); // One at the start and one every 250 ms.
    await stop();
  });

  it("fills its slots at once when there is work, and lets go of long work on shutdown without taking it again", async () => {
    let queued = 5, claims = 0, open = 0;
    const stop = startPoolLoop({ label: "test-long", name: "Test long", size: 4, idleMs: { min: 250, max: 500 }, create: (shutdown) => ({ runOne: async (onClaim) => {
      claims++;
      if (!queued) return false;
      queued--; open++; onClaim?.();
      await new Promise<void>((resolve) => shutdown.addEventListener("abort", () => resolve(), { once: true }));
      open--; queued++;
      return true;
    } }) });
    await vi.advanceTimersByTimeAsync(0);
    expect([open, queued, claims]).toEqual([4, 1, 4]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(claims).toBe(4); // All slots are taken, so nobody asks the database.
    expect(beats()).toContain("test-long");
    await stop();
    expect([open, queued, claims]).toEqual([0, 5, 4]);
  });
});
