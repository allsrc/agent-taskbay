import { endHeartbeat, heartbeat, reportRetry } from "../runtime/worker-report";
import { CommandPool, type Runner } from "./command-pool";

interface Loop {
  /** The loop's name in the health check and the metrics. */
  label: string;
  /** Its name in the log lines about a failed pass. */
  name: string;
  /** The wait after an empty pass: it starts at `min` and doubles up to `max`, and is `min` again as soon as there was work. */
  idleMs: { min: number; max: number };
}

/** Runs one pass after another with a wait between them. `pass` answers whether it found work. The returned function stops the loop. */
export function startPassLoop({ label, name, idleMs, pass }: Loop & { pass: (shutdown: AbortSignal) => Promise<boolean> }) {
  const shutdown = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = idleMs.min;
  const tick = async () => {
    heartbeat(label);
    let worked = false;
    try { worked = await pass(shutdown.signal); } catch (error) { reportRetry(name, error); }
    if (shutdown.signal.aborted) return;
    if (worked) wait = idleMs.min;
    timer = setTimeout(() => { running = tick(); }, wait);
    timer.unref?.();
    if (!worked) wait = Math.min(idleMs.max, wait * 2);
  };
  let running: Promise<void> = tick();
  return async () => { shutdown.abort(); clearTimeout(timer); await running; endHeartbeat(label); };
}

/**
 * The same loop over a pool: one poller however many lanes there are, and a further lane only after a claim. Work that lasts for hours,
 * such as a task stream, holds its lane and not the loop, so the heartbeat stays honest.
 */
export function startPoolLoop({ size, create, ...loop }: Loop & { size: number; create: (shutdown: AbortSignal) => Runner }) {
  const shutdown = new AbortController();
  const pool = new CommandPool(size, () => create(shutdown.signal), (error) => reportRetry(loop.name, error));
  const stopLoop = startPassLoop({ ...loop, pass: () => pool.poll() });
  return async () => {
    const drained = pool.stop(); // Before the abort, so a lane that lets go of its work does not take it again.
    shutdown.abort();
    await stopLoop();
    await drained;
  };
}
