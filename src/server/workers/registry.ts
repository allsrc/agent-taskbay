import { startChannelLoops } from "./channel-loops";
import { startCommandLoop } from "./command-loop";
import { startDecisionLoop } from "./decision-loop";
import { startDeliveryLoop } from "./delivery-loop";
import { startFreshnessLoop } from "./freshness-loop";
import { startMaintenanceLoop } from "./maintenance-loop";
import { startNotificationLoop } from "./notification-loop";
import { startPushLoop } from "./push-loop";
import { startReconciliationLoop } from "./reconciliation-loop";
import { startSubscriptionLoop } from "./subscription-loop";

type Stop = () => Promise<void>;

/** Every background loop. The web process and the separate worker both start exactly this list. */
const LOOPS: ReadonlyArray<() => Stop> = [
  startCommandLoop, startSubscriptionLoop, startPushLoop, startReconciliationLoop, startFreshnessLoop,
  startDecisionLoop, startNotificationLoop, startDeliveryLoop, startChannelLoops, startMaintenanceLoop,
];

type WorkerGlobal = typeof globalThis & { __a2aStopWorkerLoops?: Stop };

/**
 * Starts the loops and returns the function that stops them all. A process runs one set: a second call returns the first one's stop function.
 * When a setting keeps one loop from starting, the ones before it are stopped again and the error is thrown.
 */
export function startWorkerLoops(): Stop {
  const state = globalThis as WorkerGlobal;
  return state.__a2aStopWorkerLoops ??= startAll(state);
}

function startAll(state: WorkerGlobal): Stop {
  const stops: Stop[] = [];
  const stop = async () => { delete state.__a2aStopWorkerLoops; await Promise.all(stops.map((stopLoop) => stopLoop())); };
  try { for (const start of LOOPS) stops.push(start()); }
  catch (error) { void stop(); throw error; }
  return stop;
}
