import { describe, expect, it } from "vitest";
import { commandConcurrency, commandsPerAgent } from "../runtime/command-limits";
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
    pool.fill();
    await new Promise((resolve) => setImmediate(resolve));
    expect(active).toBe(3);
    while (done < 5) { releases.shift()?.(); await new Promise((resolve) => setImmediate(resolve)); }
    expect(peak).toBe(3);
    await pool.stop();
  });

  it("reports a failure and keeps working on the next fill", async () => {
    const errors: unknown[] = [];
    let calls = 0;
    const pool = new CommandPool(1, () => ({ runOne: async () => { if (!calls++) throw new Error("database"); return false; } }), (error) => errors.push(error));
    pool.fill();
    await new Promise((resolve) => setImmediate(resolve));
    pool.fill();
    await new Promise((resolve) => setImmediate(resolve));
    await pool.stop();
    expect(errors).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("accepts only a whole number from 1 to 64", () => {
    expect(commandConcurrency(undefined)).toBe(8);
    expect(commandConcurrency("1")).toBe(1);
    for (const value of ["0", "65", "2.5", "many"]) expect(() => commandConcurrency(value)).toThrow("Invalid A2A_COMMAND_CONCURRENCY.");
    expect(commandsPerAgent(undefined)).toBe(4);
    expect(() => commandsPerAgent("0")).toThrow("Invalid A2A_COMMAND_CONCURRENCY_PER_AGENT.");
  });
});
