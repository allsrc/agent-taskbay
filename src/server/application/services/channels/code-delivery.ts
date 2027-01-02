import { oneLine } from "../../../domain/card-view";
import type { AccountRecord, DeliveryRecord } from "../../../domain/channel-model";
import { storable } from "../../../../shared/storable";
import type { ChannelAdapter, Notice, OpenChannel, Sent } from "../../ports/channels";
import { RateLimitError } from "../../ports/rate-limit";
import type { SecretBox } from "../../ports/secret-box";
import { factId } from "../event-identity";
import type { ChannelWiring } from "./wiring";

/** So long a code can be typed. The page says it too. */
export const CODE_FOR_MS = 15 * 60_000;
/** A message that is sent once more within this time has the same code, because the first one may have arrived. After that the code would soon be too old. */
const SAME_CODE_FOR_MS = 5 * 60_000;
/** So much of a person's name stands among our words. */
const NAME = 60;
/** The link ended, or its person left, while this message was on its way. The delivery loop looks again, sees that, and drops the message. */
const NOT_WANTED: Sent = { kind: "later", afterMs: 1000 };
const NOT_REACHED: Sent = { kind: "unreachable", code: "person_gone" };

/**
 * The code for a link that waits for one: for this link, this person, the outside account that was found, and the time it was sent. So a code
 * that went to one account proves no other, and a new one ends the one before. It is worked out again each time, and stored nowhere.
 */
export function linkCode(secrets: SecretBox, { organizationId, channelId, id, membershipId, pending, codeSentAt }: AccountRecord): string | undefined {
  return pending?.externalId && codeSentAt ? secrets.code(["channel-links", organizationId, channelId, id, membershipId, codeSentAt.toISOString(), pending.externalId].join("/"), "digits") : undefined;
}

/**
 * For a message of kind `code`: finds the outside account, notes on the pending link who was found, and sends the code there. The delivery
 * loop calls it in the place of a card or a notice, and settles the row with the answer. When `limitCodes` refuses, that is `unreachable`, code
 * `too_many_codes`. It is final and never `later`, because the row lives for 15 minutes and the limit for an hour: the row ends, and the pending
 * link shows the problem. So does everything else that ends it, because there is no later message.
 */
export async function sendCode({ work, secrets, limitCodes, clock }: ChannelWiring, adapter: ChannelAdapter, channel: OpenChannel, { organizationId, accountId }: DeliveryRecord, signal: AbortSignal): Promise<Sent> {
  const now = () => clock?.now() ?? new Date();
  const asked = await work.run(({ channels }) => channels.findAccount(organizationId, accountId));
  if (asked?.state !== "pending" || !asked.pending) return NOT_WANTED;
  const found = await adapter.locate(channel, asked.pending.typed, signal);
  // Nobody was written to yet. Platforms have many names for a question they do not like, and all of them mean that this account cannot be used.
  if (found.kind !== "located") return found.kind === "retry" ? { ...found, mayHaveArrived: false } : found.kind === "refused" ? NOT_REACHED : last(found);
  const externalId = storable(found.externalId), address = storable(found.address);
  // One code for each link and account, however often its message has to be tried.
  if (asked.pending.externalId !== externalId) try { await limitCodes(channel.id, externalId); } catch (error) {
    if (error instanceof RateLimitError) return { kind: "unreachable", code: "too_many_codes" };
    throw error;
  }
  const ready = await work.run(async (ports) => {
    const account = await ports.channels.lockAccount(organizationId, accountId), person = account && await ports.person(organizationId, account.membershipId, "web"), at = now();
    if (account?.state !== "pending" || !account.pending || !person) return undefined;
    const same = account.pending.externalId === externalId && account.codeSentAt && at.getTime() - account.codeSentAt.getTime() < SAME_CODE_FOR_MS;
    const next: AccountRecord = { ...account, label: found.label, address, pending: { ...account.pending, externalId }, codeSentAt: same ? account.codeSentAt : at, updatedAt: at };
    // Stored first: whoever gets the message can type its code at once.
    await ports.channels.saveAccount(next);
    return { account: next, name: person.displayName };
  });
  if (!ready) return NOT_WANTED;
  const { account, name } = ready;
  const sent = await adapter.notify(channel, address, [codeNotice(account, name, linkCode(secrets, account)!, { chat: Boolean(adapter.chat), origin: channel.origin })], signal);
  // Nobody has this code, so nobody is asked for it.
  if (sent.kind !== "sent" && !(sent.kind === "retry" && sent.mayHaveArrived)) await work.run(async ({ channels }) => {
    const stored = await channels.lockAccount(organizationId, accountId);
    if (stored?.state === "pending" && stored.codeSentAt?.getTime() === account.codeSentAt!.getTime()) await channels.saveAccount({ ...stored, codeSentAt: null, updatedAt: now() });
  });
  return last(sent);
}
/**
 * After these two a later message may still come through, to the same place or to another. A code has no later message, and its conversation was
 * opened a moment ago. So they end it, and the page says why instead of waiting.
 */
const last = (answer: Sent): Sent => answer.kind === "refused" ? { kind: "unreachable", code: answer.code } : answer.kind === "moved" ? NOT_REACHED : answer;

/** In a chat the title is the line on a locked phone, so the code stands below it. A mail has the title only. */
function codeNotice(account: AccountRecord, name: string, code: string, { chat, origin }: { chat: boolean; origin: string }): Notice {
  const text = `Code ${code.slice(0, 4)} ${code.slice(4)} links this ${chat ? "account" : "address"} to ${oneLine(name, NAME)} in Agent Taskbay at ${new URL(origin).host}. If you did not ask for this, ignore it.`;
  return { id: factId(account.id, account.codeSentAt!.toISOString()), title: chat ? "Link code from Agent Taskbay" : text, detail: chat ? text : null, facts: [], url: `${origin}/settings` };
}
