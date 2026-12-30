import { createNotificationDelivery } from "../runtime/notification-delivery";
import { startPassLoop } from "./pool-loop";

/** Sends notifications through the external channel, one after another so their order holds. Does nothing when no channel is configured. */
export function startDeliveryLoop(delivery = createNotificationDelivery()) {
  if (!delivery) return async () => undefined;
  return startPassLoop({ label: "delivery", name: "Notification delivery", idleMs: { min: 250, max: 2000 }, pass: async (shutdown) => {
    let count = 0;
    while (count < 20 && !shutdown.aborted && await delivery.runOne(shutdown)) count++;
    return count > 0;
  } });
}
