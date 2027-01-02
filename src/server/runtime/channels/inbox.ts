import type { ArtifactStore } from "../../application/ports/artifact-store";
import type { SignedRequest } from "../../application/ports/channels";
import { ChannelInbox, type InboxWiring } from "../../application/services/channels/inbox";
import { createDecisionService } from "../decisions";
import { pressRateLimit } from "../rate-limit";
import { reportRefusedRequest } from "../worker-report";
import { channelList } from "./list";
import { channelWiring } from "./wiring";

/** What platforms send us, for the loop that acts on it and for the worker that holds an outbound connection. Tests pass a list and a store of their own. */
export function channelInbox({ channels = channelList, store, ...options }: NonNullable<Parameters<typeof channelWiring>[1]> & Partial<Pick<InboxWiring, "channels">> & { store?: ArtifactStore } = {}): ChannelInbox {
  return new ChannelInbox({ ...channelWiring("channel-inbound", options), channels, decisions: createDecisionService({ orm: options.orm, store }), limit: (channelId, externalId) => pressRateLimit(channelId, externalId, options.orm),
    refused: reportRefusedRequest });
}

/** For the public route: proves a request, saves it, and gives the answer to the platform. */
export const receiveChannelRequest = (channelId: string, request: SignedRequest) => channelInbox().receive(channelId, request);
