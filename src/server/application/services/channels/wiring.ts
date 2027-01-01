import type { SystemActor } from "../../ports/actor";
import type { Adapters, ChannelUnitOfWork, OpenChannel } from "../../ports/channels";
import type { Clock } from "../../ports/clock";
import { channelSecretPlace, type SecretBox } from "../../ports/secret-box";
import type { ChannelRecord, ChannelsAllowed, Json } from "../../../domain/channel-model";
import type { DecideInput, DecideResult } from "../decisions";
import { channelAllowed } from "./channel-config";

/** The decision service, as a saved press uses it. */
export interface Decider { decide(input: DecideInput): Promise<DecideResult> }
export interface ChannelWiring {
  work: ChannelUnitOfWork; adapters: Adapters; secrets: SecretBox; allowed: ChannelsAllowed;
  /** The address of this console, for the links in messages. */
  origin: string;
  /** Who acts when nobody does: the author of audit facts that no person caused. */
  as: SystemActor;
  /** Before a link code is sent to an outside account, whoever asked for it. Throws a `RateLimitError`, which `sendCode` turns into `too_many_codes`. */
  limitCodes(channelId: string, externalId: string): Promise<void>;
  clock?: Clock;
}

/**
 * The channel with its secret opened, for one job, or the code of the problem that makes it `broken`. Then no call is made and no press counts.
 * `not_allowed`: the operator took its mail server out of `A2A_CHANNELS`, for example. `secret_unreadable`: a vault key is missing, or the
 * secret was copied from another row.
 */
export async function openChannel(channel: ChannelRecord, { secrets, origin, allowed }: Pick<ChannelWiring, "secrets" | "origin" | "allowed">): Promise<OpenChannel | "not_allowed" | "secret_unreadable"> {
  if (!channelAllowed(allowed, channel)) return "not_allowed";
  try {
    const secret = channel.secret ? await secrets.open(channelSecretPlace(channel), channel.secret) as Json : {};
    return { id: channel.id, version: channel.version, config: channel.config, secret, origin };
  } catch { return "secret_unreadable"; }
}

/** Marks a service whose contract is fixed and whose work is not written yet. */
export function notWritten(..._input: unknown[]): never { throw new Error(`This part of the channels is not written yet (${_input.length} inputs).`); }
