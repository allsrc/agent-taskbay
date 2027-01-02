import { afterQuietHours, wants, type WaitReason } from "../../../domain/channel-model";
import type { NotificationKind, NotificationRecord } from "../../../domain/notification-model";
import type { ChannelPorts, Destination, NewDelivery } from "../../ports/channels";
import { ASKS_TO_DECIDE } from "./notice";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** A notice is worth sending for so long. A card is until its approval runs out. */
const NOTICE_FOR_MS = 24 * HOUR;
/** Whoever has the card already gets one line about these. Nothing else would ring: a card that changes makes no sound. */
const SAID_AGAIN: ReadonlySet<NotificationKind> = new Set(["approval.assigned", "approval.expiring"]);
/** The reader just did something and looks for the message, so it waits for nothing. */
const AT_ONCE: ReadonlySet<NotificationKind> = new Set(["test", "channel.linked"]);

export interface Told {
  organizationId: string;
  /** `requestId` and what follows it: the version that a card is sent for, null when the event asks for no decision, or not any more. */
  event: { kind: NotificationKind; requestId: string | null; revision: number | null; agentId: string | null; expiresAt: Date | null };
  /** The notification people read in Taskbay, null when nobody is told there. */
  notification: NotificationRecord | null;
  /** Membership IDs: `audience.outside`, or everyone who was told if the event has no audience. */
  outside: readonly string[];
  /** The one link that a `test` is for, whatever its `problem`. Null for a test of everything, and for every other event. */
  accountId: string | null;
  /** The approvals whose cards may show something else now. */
  changed: readonly string[];
}

/** Called by the fan-out inside its transaction: rows only, no network. First the rows of the people in `outside`, then the refresh of the cards. */
export async function planDeliveries({ channels }: Pick<ChannelPorts, "channels">, { organizationId, event, notification, outside, accountId, changed }: Told, now: Date): Promise<void> {
  const { kind, requestId, revision, agentId, expiresAt } = event;
  // A channel cannot say itself that it does not work.
  const links = accountId ? await one(channels, organizationId, accountId, outside)
    : (await channels.destinations(organizationId, outside)).filter((link) => wants(link.notify, kind) && !(kind === "channel.broken" && link.channelId === notification?.subjectId));
  const base = (link: Destination) => ({ organizationId, channelId: link.channelId, accountId: link.accountId, notificationId: null, requestId: null, revision: null });
  const card = ASKS_TO_DECIDE.has(kind) && requestId && revision && agentId && expiresAt ? { requestId, revision, agentId, giveUpAt: expiresAt } : null;
  // Mail has no cards.
  const cards = card ? links.filter((link) => link.kind !== "email") : [];
  const busy = card ? await channels.busyWith(card.agentId, cards.map((link) => link.accountId)) : undefined;
  const has = card ? await channels.plan(cards.map((link): NewDelivery => ({ ...base(link), kind: "card", requestId: card.requestId, revision: card.revision, giveUpAt: card.giveUpAt, ...due(link, kind, now, busy?.get(link.accountId)) })), now) : undefined;
  if (notification) await channels.plan(links.filter((link) => !cards.includes(link) || (SAID_AGAIN.has(kind) && has?.has(link.accountId)))
    .map((link): NewDelivery => ({ ...base(link), kind: "notice", notificationId: notification.id, giveUpAt: new Date(now.getTime() + NOTICE_FOR_MS), ...due(link, kind, now) })), now);
  for (const id of changed) await channels.refreshRequest(organizationId, id, now);
}

/** When a message goes out, and why it waits. `twentieth`: when the last but 19 card of this agent goes or went to this person. */
function due({ kind: channel, quietHours }: Destination, kind: NotificationKind, now: Date, twentieth?: Date): Pick<NewDelivery, "availableAt" | "waits"> {
  if (AT_ONCE.has(kind)) return { availableAt: now };
  const many = twentieth && twentieth.getTime() + HOUR > now.getTime() ? new Date(twentieth.getTime() + HOUR) : undefined;
  // What is settled within a minute needs no mail, and what happens within it fits into one.
  const ready = many ?? (channel === "email" ? new Date(now.getTime() + MINUTE) : now), availableAt = afterQuietHours(quietHours, ready);
  const waits: WaitReason | undefined = availableAt > ready ? "quiet_hours" : many ? "many_cards" : undefined;
  return { availableAt, ...(waits ? { waits } : {}) };
}

/** A test is for one link, and it is how somebody finds out whether an address works again. So it goes there whatever is wrong with it. */
async function one(channels: ChannelPorts["channels"], organizationId: string, accountId: string, outside: readonly string[]): Promise<Destination[]> {
  const link = await channels.findAccount(organizationId, accountId), channel = link && await channels.findById(link.channelId);
  if (link?.state !== "linked" || !outside.includes(link.membershipId) || !channel || channel.kind === "webhook") return [];
  return [{ accountId, channelId: channel.id, kind: channel.kind, membershipId: link.membershipId, notify: link.notify, quietHours: null }];
}
