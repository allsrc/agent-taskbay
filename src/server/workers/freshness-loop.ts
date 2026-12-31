import { createFreshnessDispatcher } from "../runtime/freshness";
import { startPassLoop } from "./pool-loop";

export function startFreshnessLoop() {
  const dispatcher = createFreshnessDispatcher();
  return startPassLoop({ label: "freshness", name: "Freshness dispatcher", idleMs: { min: 250, max: 250 }, pass: async (shutdown) => {
    let count = 0;
    while (count < 100 && !shutdown.aborted && await dispatcher.runOne()) count++;
    return count > 0;
  } });
}
