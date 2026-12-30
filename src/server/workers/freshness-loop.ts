import { createFreshnessDispatcher } from "../runtime/freshness";
import { endHeartbeat, heartbeat, reportRetry } from "../runtime/worker-report";

export function startFreshnessLoop() {
  const dispatcher = createFreshnessDispatcher();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  const tick = async () => {
    heartbeat("freshness");
    try {
      for (let count = 0; count < 100 && !stopped; count++) if (!await dispatcher.runOne()) break;
    } catch (error) { reportRetry("Freshness dispatcher", error); }
    if (!stopped) { timer = setTimeout(() => { running = tick(); }, 250); timer.unref?.(); }
  };
  running = tick();
  return async () => { stopped = true; clearTimeout(timer); await running; endHeartbeat("freshness"); };
}

type WorkerGlobal = typeof globalThis & { __a2aFreshnessLoopStop?: () => Promise<void> };
export function startEmbeddedFreshnessLoop() {
  const state = globalThis as WorkerGlobal;
  state.__a2aFreshnessLoopStop ??= startFreshnessLoop();
}
