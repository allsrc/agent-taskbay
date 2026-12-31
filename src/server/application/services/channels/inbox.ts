import type { ChannelRecord, Json } from "../../../domain/channel-model";
import type { Inbound, SignedRequest } from "../../ports/channels";
import { notWritten, type ChannelWiring, type Decider } from "./wiring";

export type InboxWiring = ChannelWiring & { decisions: Decider;
  /** Throws a `RateLimitError` when this outside account pressed too often. */
  limit(channelId: string, externalId: string): Promise<void> };
/** What platforms send us: proven and saved at once, acted on by a worker. */
export class ChannelInbox {
  constructor(private readonly wiring: InboxWiring) {}
  /** Web: prove, save, answer. Refused for a channel that receives over an outbound connection. */
  receive(channelId: string, request: SignedRequest): Promise<{ status: number; body: Json | null }> { return notWritten(this.wiring, channelId, request); }
  /** The part that both ways in share, for a request that is proven: the limit, `heard`, and the saved press. An outbound connection calls it and acknowledges after it. */
  accept(channel: ChannelRecord, inbound: Inbound): Promise<void> { return notWritten(this.wiring, channel, inbound); }
  /** Worker: act on one saved request. False when there was none. */
  runOne(signal: AbortSignal): Promise<boolean> { return notWritten(this.wiring, signal); }
}
