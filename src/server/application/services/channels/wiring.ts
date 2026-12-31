import type { SystemActor } from "../../ports/actor";
import type { Adapters, ChannelUnitOfWork, OpenChannel } from "../../ports/channels";
import type { Clock } from "../../ports/clock";
import { channelSecretPlace, type SecretBox } from "../../ports/secret-box";
import type { ChannelRecord, Json } from "../../../domain/channel-model";
import type { DecideInput, DecideResult } from "../decisions";

/** The decision service, as a saved press uses it. */
export interface Decider { decide(input: DecideInput): Promise<DecideResult> }
export interface ChannelWiring {
  work: ChannelUnitOfWork; adapters: Adapters; secrets: SecretBox;
  /** The address of this console, for the links in messages. */
  origin: string;
  /** Who acts when nobody does: the author of audit facts that no person caused. */
  as: SystemActor;
  clock?: Clock;
}

/**
 * The channel with its secret opened, for one job. Undefined when the secret cannot be opened, because a vault key is missing or it was copied
 * from another row: then the channel is `broken` with the code `secret_unreadable`, and no call is made without it.
 */
export async function openChannel(channel: ChannelRecord, { secrets, origin }: Pick<ChannelWiring, "secrets" | "origin">): Promise<OpenChannel | undefined> {
  try {
    const secret = channel.secret ? await secrets.open(channelSecretPlace(channel), channel.secret) as Json : {};
    return { id: channel.id, version: channel.version, config: channel.config, secret, origin };
  } catch { return undefined; }
}

/** Marks a service whose contract is fixed and whose work is not written yet. */
export function notWritten(..._input: unknown[]): never { throw new Error(`This part of the channels is not written yet (${_input.length} inputs).`); }
