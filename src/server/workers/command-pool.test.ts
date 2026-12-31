import { describe, expect, it } from "vitest";
import { commandConcurrency, commandsPerAgent, streamConcurrency } from "../runtime/command-limits";
import { CommandPool } from "./command-pool";

describe("command pool", () => {
  it("runs commands side by side up to its size and drains the rest", async () => {
    let queued = 5, active = 0, peak = 0, done = 0;
    const releases: Array<() => void> = [];
    const pool = new CommandPool(3, () => ({ runOne: async (onClaim) => {
      if (!queued) return false;
      queued--; onClaim?.();
      peak = Math.max(peak, ++active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--; done++;
      return true;
    } }), (error) => { throw error; });
    void pool.poll();
    await new Promise((resolve) => setImmediate(resolve));
    expect(active).toBe(3);
    while (done < 5) { releases.shift()?.(); await new Promise((resolve) => setImmediate(resolve)); }
    expect(peak).toBe(3);
    await pool.stop();
  });

  it("reports a failure and keeps working on the next poll", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const pool = new CommandPool(1, () => ({ runOne: async () => { if (!calls++) throw new Error("database"); return false; } }), (error) => errors.push(error));
    void pool.poll();
    await new Promise((resolve) => setImmediate(resolve));
    void pool.poll();
    await new Promise((resolve) => setImmediate(resolve));
    await pool.stop();
    expect(errors).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("answers once it knows whether there was work, without waiting for the work to end", async () => {
    let queued = 1; let finish = () => {};
    const pool = new CommandPool(4, () => ({ runOne: async (onClaim) => {
      if (!queued) return false;
      queued--; onClaim?.();
      await new Promise<void>((resolve) => { finish = resolve; });
      return true;
    } }), (error) => { throw error; });
    expect(await pool.poll()).toBe(true);
    expect(await pool.poll()).toBe(false);
    finish();
    await pool.stop();
    expect(await pool.poll()).toBe(false);
  });

  it("does not look while every lane is busy, and a lane that gets free looks itself", async () => {
    let queued = 3, looks = 0; const releases: Array<() => void> = [];
    const pool = new CommandPool(2, () => ({ runOne: async (onClaim) => {
      looks++;
      if (!queued) return false;
      queued--; onClaim?.();
      await new Promise<void>((resolve) => releases.push(resolve));
      return true;
    } }), (error) => { throw error; });
    await pool.poll();
    await new Promise((resolve) => setImmediate(resolve));
    expect(looks).toBe(2);
    await pool.poll(); await pool.poll();
    expect(looks).toBe(2);
    releases.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
    expect([looks, queued]).toEqual([3, 0]);
    expect(await pool.poll()).toBe(true); // What a lane found by itself counts as work too.
    releases.forEach((release) => release());
    await pool.stop();
  });

  it("accepts only a whole number from 1 to 64", () => {
    expect(commandConcurrency(undefined)).toBe(8);
    expect(commandConcurrency("1")).toBe(1);
    for (const value of ["0", "65", "2.5", "many"]) expect(() => commandConcurrency(value)).toThrow("Invalid A2A_COMMAND_CONCURRENCY.");
    expect(commandsPerAgent(undefined)).toBe(4);
    expect(() => commandsPerAgent("0")).toThrow("Invalid A2A_COMMAND_CONCURRENCY_PER_AGENT.");
  });

  it("lets a worker keep up to 512 streams open", () => {
    expect(streamConcurrency(undefined)).toBe(8);
    expect(streamConcurrency("512")).toBe(512);
    for (const value of ["0", "513", "1.5", "all"]) expect(() => streamConcurrency(value)).toThrow("Invalid A2A_STREAM_CONCURRENCY.");
  });
});
