import type { ChannelRecord, Json, PersonalChannelKind } from "../../../domain/channel-model";
import type { Accepted, Inbound, SignedRequest } from "../../ports/channels";
import { notWritten, type ChannelWiring, type Decider } from "./wiring";

export type InboxWiring = ChannelWiring & { decisions: Decider;
  /** The channels as this process read them at most ten seconds ago, so a request with an unknown ID costs no query. It never decides whether a press counts. `reload` is for a signature that does not fit. */
  channels: { byId(id: string): Promise<ChannelRecord | undefined>; reload(): Promise<boolean> };
  /** Throws a `RateLimitError` when this outside account pressed too often. */
  limit(channelId: string, externalId: string): Promise<void>;
  /** Counts a request that is refused with `InboundRefused`, for the metric `taskbay_channel_requests_refused_total`. */
  refused(kind: PersonalChannelKind): void };
/** What platforms send us: proven and saved at once, acted on by a worker. */
export class ChannelInbox {
  constructor(private readonly wiring: InboxWiring) {}
  /**
   * Web: prove, save, answer. Refused for a channel that receives over an outbound connection. When `accept` answers `prove_again`, it reads the
   * channel from the database and proves the request once more with the present settings, one time. If that fails, or the answer is the same
   * again, the request is refused as a wrong signature is. It never answers "received" for a press that was not saved.
   */
  receive(channelId: string, request: SignedRequest): Promise<{ status: number; body: Json | null }> { return notWritten(this.wiring, channelId, request); }
  /**
   * The part that both ways in share, for a request that is proven: the limit, `heard`, and the saved press. `channel` is the one that the request
   * was proven with. When the stored one is newer, nothing is written and the answer is `prove_again`: somebody may have replaced the secret
   * because it leaked. Only after `saved` may the platform hear that the request arrived, and an outbound connection acknowledges only then.
   */
  accept(channel: ChannelRecord, inbound: Inbound): Promise<Accepted> { return notWritten(this.wiring, channel, inbound); }
  /** Worker: act on one saved request. False when there was none. */
  runOne(signal: AbortSignal): Promise<boolean> { return notWritten(this.wiring, signal); }
}
