import { createCommandDispatcher } from "../runtime/commands";
import type { CommandDispatcher } from "../application/services/dispatch-command";
import { commandConcurrency, commandsPerAgent } from "../runtime/command-limits";
import { CommandPool } from "./command-pool";
import { endHeartbeat, heartbeat, reportRetry } from "../runtime/worker-report";

/** Loop is shared by embedded local dispatch and the PostgreSQL worker. */
export function startCommandLoop(concurrency = commandConcurrency()) {
  const perAgent = commandsPerAgent(); // Read now, so a bad value fails at start.
  const pool = new CommandPool(concurrency, (): Pick<CommandDispatcher, "runOne"> => createCommandDispatcher({ perAgent }),
    (error) => reportRetry("Command dispatcher", error));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const tick = () => {
    heartbeat("commands");
    pool.fill();
    if (!stopped) { timer = setTimeout(tick, 250); timer.unref?.(); }
  };
  tick();
  return async () => { stopped = true; clearTimeout(timer); await pool.stop(); endHeartbeat("commands"); };
}

type WorkerGlobal = typeof globalThis & { __a2aCommandLoopStop?: () => Promise<void> };
export function startEmbeddedCommandLoop() {
  const state = globalThis as WorkerGlobal;
  state.__a2aCommandLoopStop ??= startCommandLoop();
}
