import { createNotificationFanout } from "../runtime/notification-delivery";
import { startPassLoop } from "./pool-loop";

/** Turns queued events into inbox rows. Sending them outside is the delivery loop's job, so a slow receiver delays nobody's inbox. */
export function startNotificationLoop(fanout = createNotificationFanout()) {
  return startPassLoop({ label: "notifications", name: "Notification fan-out", idleMs: { min: 250, max: 500 }, pass: async (shutdown) => {
    let count = 0;
    while (count < 100 && !shutdown.aborted && await fanout.runOne()) count++;
    return count > 0;
  } });
}
