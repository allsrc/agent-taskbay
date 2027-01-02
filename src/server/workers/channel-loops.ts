import type { Adapters } from "../application/ports/channels";
import type { ChannelRecord, PersonalChannelKind } from "../domain/channel-model";
import { createChannelDelivery } from "../runtime/channels/delivery";
import { createChannelHealth } from "../runtime/channels/health";
import { channelInbox } from "../runtime/channels/inbox";
import { channelList } from "../runtime/channels/list";
import { channelAdapters } from "../runtime/channels/wiring";
import { channelsAllowed } from "../runtime/channels/config";
import type { Runner } from "./command-pool";
import { startPassLoop, startPoolLoop } from "./pool-loop";

/** Messages on their way at once in this process. A mail server is often slow, and seldom has much to do. */
const LANES: Readonly<Record<PersonalChannelKind, number>> = { slack: 4, teams: 4, email: 2 };
const PRESS_LANES = 2, CHECK_LANES = 4;
/** Calls that are under way when the process stops may end by themselves for so long. */
const LAST_CALLS_MS = 20_000;
/** What was pressed right before a channel was turned off is still answered. */
const LAST_PRESSES_MS = 60 * 60_000;
const LOOK_MS = 60_000;

type Options = NonNullable<Parameters<typeof createChannelDelivery>[0]> & {
  channels?: { ofKind(kind: PersonalChannelKind): Promise<readonly ChannelRecord[]> }; inbox?: { runOne(signal: AbortSignal): Promise<boolean> } };

/**
 * Everything a worker does for Slack, Teams and email. Each kind has lanes of its own, and so have presses and checks. So one that is slow or broken
 * holds up nothing else. A kind that nobody has set up costs no query but the list of channels, which is read every ten seconds.
 */
export function startChannelLoops(options: Options = {}): () => Promise<void> {
  const allowed = options.allowed ?? channelsAllowed(), adapters: Adapters = options.adapters ?? channelAdapters(allowed);
  const kinds = (Object.keys(LANES) as PersonalChannelKind[]).filter((kind) => adapters[kind]), chats = kinds.filter((kind) => adapters[kind]!.chat);
  if (!kinds.length) return async () => undefined;
  const given = { ...options, allowed, adapters }, list = options.channels ?? channelList;
  const delivery = createChannelDelivery(given), health = createChannelHealth(given), inbox = options.inbox ?? channelInbox({ orm: options.orm, allowed, adapters });
  const some = async (which: readonly PersonalChannelKind[], test: (channel: ChannelRecord) => boolean) => { for (const kind of which) if ((await list.ofKind(kind)).some(test)) return true; return false; };
  const works = ({ state }: ChannelRecord) => state !== "off", answers = (channel: ChannelRecord) => works(channel) || Date.now() - channel.stateSince.getTime() < LAST_PRESSES_MS;
  const calls = new AbortController(), { signal } = calls;
  const lanes = (label: string, name: string, size: number, idleMs: { min: number; max: number }, runOne: NonNullable<Runner["runOne"]>) => startPoolLoop({ label, name, size, idleMs, create: () => ({ runOne }) });
  const stops = [
    ...kinds.map((kind) => lanes(`channel-${kind}`, `Sending by ${kind}`, LANES[kind], { min: 250, max: 1000 }, async (claimed) => await some([kind], works) && delivery.runOne(kind, signal, claimed))),
    // A second lane joins as soon as the first has found something.
    ...(chats.length ? [lanes("channel-presses", "Presses in chats", PRESS_LANES, { min: 250, max: 500 }, async (claimed) => { const found = await some(chats, answers) && await inbox.runOne(signal); if (found) claimed?.(); return found; }),
      startPassLoop({ label: "channel-cards", name: "Looking at cards again", idleMs: { min: LOOK_MS, max: LOOK_MS }, pass: async () => await some(chats, works) && await delivery.lookAgain() > 0 })] : []),
    lanes("channel-checks", "Checking channels", CHECK_LANES, { min: 250, max: 1000 }, async (claimed) => await some(kinds, works) && health.runOne(signal, claimed)),
  ];
  return async () => {
    const late = setTimeout(() => calls.abort(), LAST_CALLS_MS);
    try { await Promise.all(stops.map((stop) => stop())); } finally { clearTimeout(late); }
  };
}
