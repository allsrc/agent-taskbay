import type { DeliveryRecord } from "../../../domain/channel-model";
import type { ChannelAdapter, OpenChannel, Sent } from "../../ports/channels";
import { notWritten, type ChannelWiring } from "./wiring";

/**
 * For a message of kind `code`: finds the outside account, notes on the pending link who was found, and sends the code there. The delivery
 * loop calls it in the place of a card or a notice, and settles the row with the answer. When `limitCodes` refuses, that is `unreachable`, code
 * `too_many_codes`. It is final and never `later`, because the row lives for 15 minutes and the limit for an hour: the row ends, and the pending
 * link shows the problem.
 */
export function sendCode(wiring: ChannelWiring, adapter: ChannelAdapter, channel: OpenChannel, delivery: DeliveryRecord, signal: AbortSignal): Promise<Sent> {
  return notWritten(wiring, adapter, channel, delivery, signal);
}
