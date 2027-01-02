import type { MikroORM } from "@mikro-orm/core";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { emailAdapter } from "../../adapters/email/adapter";
import { slackAdapter } from "../../adapters/slack/adapter";
import { systemActor, type SystemReason } from "../../application/ports/actor";
import type { Adapters, ChannelAdapter } from "../../application/ports/channels";
import type { ChannelWiring } from "../../application/services/channels/wiring";
import { kindAllowed, type ChannelsAllowed, type PersonalChannelKind } from "../../domain/channel-model";
import { linkCodeRateLimit } from "../rate-limit";
import { channelsAllowed, consoleOrigin } from "./config";
import { channelUnitOfWork } from "./ports";

/** Every platform this release can talk to, one line each. No other file knows them all. */
const ADAPTERS: Readonly<Record<PersonalChannelKind, ((allowed: ChannelsAllowed) => ChannelAdapter) | undefined>> = {
  slack: ({ testOrigin }) => slackAdapter(testOrigin),
  teams: undefined,
  email: emailAdapter,
};

/** The adapters of the kinds that the operator opened. */
export function channelAdapters(allowed: ChannelsAllowed): Adapters {
  const make = (kind: PersonalChannelKind) => kindAllowed(allowed, kind) ? ADAPTERS[kind]?.(allowed) : undefined;
  return { slack: make("slack"), teams: make("teams"), email: make("email") };
}
let adapters: Adapters | undefined;

/** What the channel services of a process work with. `reason` says which of them, in the audit trail. The adapters are made once, for the channels of every organization: they may keep a token, but only for the channel and the `version` it was fetched with. */
export function channelWiring(reason: Extract<SystemReason, `channel-${string}`>, options: { orm?: MikroORM; adapters?: Adapters; allowed?: ChannelsAllowed } = {}): ChannelWiring {
  const allowed = options.allowed ?? channelsAllowed();
  return { work: channelUnitOfWork(options), adapters: options.adapters ?? (adapters ??= channelAdapters(allowed)), allowed, secrets: new VaultSecretBox(), origin: consoleOrigin(), as: systemActor(reason),
    limitCodes: (channelId, externalId) => linkCodeRateLimit(channelId, externalId, options.orm) };
}
