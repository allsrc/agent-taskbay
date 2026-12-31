import type { ChannelPorts } from "../../ports/channels";
import type { NotificationKind, NotificationRecord } from "../../../domain/notification-model";
import { notWritten } from "./wiring";

export interface Told {
  event: { kind: NotificationKind; requestId: string | null; revision: number | null; agentId: string | null; expiresAt: Date | null };
  /** The notification people read in Taskbay, null when nobody is told there. */
  notification: NotificationRecord | null;
  /** Membership IDs: `audience.outside`, or everyone who was told if the event has no audience. */
  outside: readonly string[];
}
/** Called by the fan-out inside its transaction: rows only, no network. First the rows of the people in `outside`, then the refresh of the request's cards. */
export function planDeliveries(ports: Pick<ChannelPorts, "channels">, told: Told, now: Date): Promise<void> { return notWritten(ports, told, now); }
