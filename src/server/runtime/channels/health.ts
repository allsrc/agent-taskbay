import { ChannelHealth } from "../../application/services/channels/health";
import { reportFault } from "../worker-report";
import { channelWiring } from "./wiring";

/** Checks the channels, turns them on and off again by itself, and ends the ones that are being turned off. */
export function createChannelHealth(options: NonNullable<Parameters<typeof channelWiring>[1]> & { clock?: { now(): Date } } = {}): ChannelHealth {
  return new ChannelHealth({ ...channelWiring("channel-check", options), clock: options.clock, fault: (kind, error) => reportFault(`A check of ${kind}`, error) });
}
