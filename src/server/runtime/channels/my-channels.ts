import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import type { Clock } from "../../application/ports/clock";
import { ChannelError } from "../../application/services/channels/channel-error";
import { MyChannels } from "../../application/services/channels/my-channels";
import type { ChannelsAllowed } from "../../domain/channel-model";
import { linkTestRateLimit } from "../rate-limit";
import { channelsAllowed } from "./config";
import { channelUnitOfWork } from "./ports";

export const startLinkSchema = z.object({ kind: z.enum(["slack", "teams", "email"]), typed: z.string().max(1000).default("") }).strict();
export const confirmLinkSchema = z.object({ code: z.string().max(100).nullish() }).strict();
export const myChoiceSchema = z.union([
  z.object({ accountId: z.uuid(), notify: z.enum(["needs_me", "all", "off"]) }).strict(),
  z.object({ quietHours: z.object({ from: z.string().max(10), to: z.string().max(10), timeZone: z.string().min(1).max(100) }).strict().nullable() }).strict()]);

/** The link that an address names. Anything else is a link that nobody has. */
export function parseLinkId(id: string): string {
  if (!z.uuid().safeParse(id).success) throw new ChannelError("This link does not exist any more. Start again.", 404);
  return id;
}

/** A person's own links to Slack, email and the like, and what they get there. */
export const createMyChannels = ({ orm, allowed = channelsAllowed(), clock }: { orm?: MikroORM; allowed?: ChannelsAllowed; clock?: Clock } = {}): MyChannels =>
  new MyChannels(channelUnitOfWork({ orm }), new VaultSecretBox(), allowed, (membershipId, accountId) => linkTestRateLimit(membershipId, accountId, orm), clock);
