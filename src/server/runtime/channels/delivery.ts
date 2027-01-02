import { ChannelDelivery } from "../../application/services/channels/delivery";
import { receivesBy, type ChannelRecord } from "../../domain/channel-model";
import { reportFault } from "../worker-report";
import { receivesAt } from "./config";
import { channelUnitOfWork } from "./ports";
import { channelWiring } from "./wiring";

const KEEP_MS = 90 * 86_400_000, BATCH = 1000;

/** Sends what waits on people's own channels, and corrects the cards that are out. */
export function createChannelDelivery(options: NonNullable<Parameters<typeof channelWiring>[1]> & { clock?: { now(): Date } } = {}): ChannelDelivery {
  const wiring = channelWiring("channel-delivery", options);
  /** Slack and Teams call HTTPS addresses only. A stand-in on this computer calls any. */
  const hears = (channel: ChannelRecord) => receivesBy(channel.config) === "connection" || (receivesAt(channel)?.startsWith(wiring.allowed.testOrigin ? "http" : "https:") ?? false);
  return new ChannelDelivery({ ...wiring, clock: options.clock, hears, fault: (kind, error) => reportFault(`A message to ${kind}`, error) });
}

/** Messages that nothing has happened to for 90 days, whatever became of them. No approval lives that long. Returns how many were deleted. */
export async function deleteOldMessages({ now = new Date(), signal, ...options }: NonNullable<Parameters<typeof channelUnitOfWork>[0]> & { now?: Date; signal?: AbortSignal } = {}): Promise<number> {
  let deleted = 0;
  for (let count = BATCH; count === BATCH && !signal?.aborted; deleted += count) count = await channelUnitOfWork(options).run(({ channels }) => channels.deleteOld(new Date(now.getTime() - KEEP_MS), BATCH));
  return deleted;
}
