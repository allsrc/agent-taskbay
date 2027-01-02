import { randomUUID, timingSafeEqual } from "node:crypto";
import type { MyChannelView, MyNotificationSettingsView } from "../../../../shared/channel-types";
import { kindAllowed, type AccountRecord, type ChannelRecord, type ChannelsAllowed, type NotifyChoice, type PersonalChannelKind, type QuietHours } from "../../../domain/channel-model";
import type { Actor, PersonActor } from "../../ports/actor";
import type { AuditLog } from "../../ports/audit-log";
import type { ChannelPorts, ChannelRepository, ChannelUnitOfWork } from "../../ports/channels";
import type { Clock } from "../../ports/clock";
import { AuthenticationError } from "../../ports/identity";
import { RateLimitError } from "../../ports/rate-limit";
import type { SecretBox } from "../../ports/secret-box";
import { channelAllowed } from "./channel-config";
import { ChannelError } from "./channel-error";
import { CODE_FOR_MS, linkCode } from "./code-delivery";

/** So often a person may ask for a code or type a wrong one on a channel in a day. Nobody guesses 8 digits that way, and nobody writes to strangers in bulk. */
export const MAX_TRIES = 10;
const MINUTE = 60_000, DAY = 86_400_000;
const PERSONAL: readonly PersonalChannelKind[] = ["slack", "teams", "email"];
const NAME: Readonly<Record<PersonalChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email" };
const ACCOUNT: Readonly<Record<PersonalChannelKind, string>> = { slack: "Slack account", teams: "Teams account", email: "address" };

type PersonalChannel = ChannelRecord & { kind: PersonalChannelKind };
const isPersonal = (channel: ChannelRecord): channel is PersonalChannel => channel.kind !== "webhook";
const tooOften = (message: string, retryAfterMs: number) => Object.assign(new ChannelError(message, 429), { retryAfterMs });
const locked = () => tooOften("Too many attempts. Try again tomorrow.", DAY);
const gone = () => new ChannelError("This link does not exist any more. Start again.", 404);

/**
 * A person's own links and choices. Everybody acts for themselves here: nobody can name another person, and an administrator can only end the link
 * of somebody else. A link comes from a code that Taskbay sent to the outside account, and that its person typed in again.
 */
export class MyChannels {
  constructor(private readonly work: ChannelUnitOfWork, private readonly secrets: SecretBox, private readonly allowed: ChannelsAllowed,
    /** Throws a `RateLimitError` when this person sent a test to this link a moment ago. */
    private readonly limitTests: (membershipId: string, accountId: string) => Promise<void>, private readonly clock: Clock = { now: () => new Date() }) {}

  /** What the person sees: each channel that is set up, their link, and one that waits for its code. */
  async read(actor: PersonActor): Promise<MyNotificationSettingsView> {
    const anyAllowed = PERSONAL.some((kind) => kindAllowed(this.allowed, kind));
    if (!anyAllowed) return { anyAllowed, channels: [], quietHours: null };
    return this.work.run(async (ports) => {
      const { organizationId, membershipId } = await present(ports, actor), now = this.clock.now();
      const mine = await ports.channels.accountsOf(organizationId, [membershipId]), stored = (await ports.channels.list(organizationId)).filter(isPersonal), channels: MyChannelView[] = [];
      for (const channel of PERSONAL.flatMap((kind) => stored.filter((each) => each.kind === kind))) {
        const own = mine.filter((account) => account.channelId === channel.id), link = own.find(({ state }) => state === "linked");
        // A link can be looked at and removed for as long as it is there.
        if (!link && !this.isOpen(channel)) continue;
        const { count } = await ports.channels.triesToLink(channel.id, membershipId, new Date(now.getTime() - DAY));
        channels.push(viewOf(channel, this.works(channel), link, own.find(({ state }) => state === "pending"), count, now));
      }
      return { anyAllowed, channels, quietHours: await ports.channels.quietHours(organizationId, membershipId) };
    });
  }

  /**
   * Starts a link with what the person typed, and has a code sent to the account that is found. It ends an earlier one that still waited for its
   * code. `code` is null where Taskbay sends it to the outside account.
   */
  async startLink(actor: PersonActor, kind: PersonalChannelKind, typed: string): Promise<{ accountId: string; code: string | null }> {
    const who = typed.trim();
    if (!who || who.length > 320 || /\p{Cc}/u.test(who)) throw new ChannelError(kind === "email" ? "Enter your email address." : `Enter the email address you use in ${NAME[kind]}, or your member ID.`, 400);
    return this.work.run(async (ports) => {
      const { channels } = ports, channel = await channels.lockChannel(actor.organizationId, kind), { organizationId, membershipId } = await present(ports, actor), now = this.clock.now();
      if (!channel || !this.isOpen(channel)) throw new ChannelError(`${NAME[kind]} is not connected. An administrator can add it.`, 409);
      if (!this.works(channel)) throw new ChannelError(`${NAME[kind]} does not work at the moment. Try again later.`, 409);
      const { count, lastCodeAt } = await channels.triesToLink(channel.id, membershipId, new Date(now.getTime() - DAY));
      if (count >= MAX_TRIES) throw locked();
      const wait = lastCodeAt ? lastCodeAt.getTime() + MINUTE - now.getTime() : 0;
      if (wait > 0) throw tooOften("You just asked for a code. Wait a minute before you ask for another one.", wait);
      const waiting = (await channels.accountsOf(organizationId, [membershipId])).filter((account) => account.channelId === channel.id && account.state === "pending");
      await channels.endLinks(waiting.map(({ id }) => id), now);
      const id = randomUUID();
      await channels.saveAccount({ id, organizationId, channelId: channel.id, membershipId, state: "pending", externalId: null, label: null, address: null, notify: "needs_me", problem: null, pending: { typed: who }, codeSentAt: null, codeAttempts: 0, createdAt: now, updatedAt: now });
      await channels.plan([{ organizationId, channelId: channel.id, accountId: id, kind: "code", notificationId: null, requestId: null, revision: null, availableAt: now, giveUpAt: new Date(now.getTime() + CODE_FOR_MS) }], now);
      return { accountId: id, code: null };
    });
  }

  /** The code proves that the person reads what is sent to the account. Right once, for a quarter of an hour, and only for the account it was sent to. */
  async confirm(actor: PersonActor, accountId: string, typed: string | null): Promise<void> {
    const code = (typed ?? "").replace(/[\s-]/g, "");
    if (!/^\d{8}$/.test(code)) throw new ChannelError("A code has 8 digits.", 400);
    // What a wrong code costs has to be stored, so a refusal leaves the transaction as its answer.
    const refused = await this.work.run(async (ports): Promise<ChannelError | undefined> => {
      const { channels } = ports, account = await channels.lockAccount(actor.organizationId, accountId), me = await present(ports, actor), now = this.clock.now();
      const channel = account && await channels.findById(account.channelId);
      if (!channel || !isPersonal(channel) || account.membershipId !== me.membershipId || account.state !== "pending") throw gone();
      if (!this.isOpen(channel)) throw new ChannelError(`${NAME[channel.kind]} is turned off.`, 409);
      const { count } = await channels.triesToLink(channel.id, me.membershipId, new Date(now.getTime() - DAY));
      if (count > MAX_TRIES) return locked();
      const expected = linkCode(this.secrets, account);
      if (!expected || expired(account, now)) return new ChannelError("This code is too old. Ask for a new one.", 409);
      if (!timingSafeEqual(Buffer.from(code), Buffer.from(expected))) {
        await channels.saveAccount({ ...account, codeAttempts: account.codeAttempts + 1, updatedAt: now });
        return count >= MAX_TRIES ? locked() : new ChannelError("This code is not right. Check it and type it again.", 400);
      }
      const externalId = account.pending!.externalId!, before = (await channels.accountsOf(me.organizationId, [me.membershipId])).find((other) => other.channelId === channel.id && other.state === "linked");
      // As it was before, also when the last link ended long ago.
      await channels.saveAccount({ ...account, notify: await channels.lastChoice(channel.id, me.membershipId) ?? "needs_me" });
      if (await channels.link(account.id, { externalId, address: account.address, label: account.label ?? externalId }, now) !== "linked") {
        // The code did what it was for, so it is used up here too.
        await channels.endLinks([account.id], now);
        return new ChannelError(`This ${ACCOUNT[channel.kind]} is already linked to someone else in Taskbay.`, 409);
      }
      await ports.audit.append(me.organizationId, me, { action: "channel.linked", targetId: account.id, data: { channel: channel.kind, channelId: channel.id, externalId, ...(before?.externalId ? { previousExternalId: before.externalId } : {}) } });
      await ports.notifyEvent(me.organizationId, { kind: "channel.linked", subjectId: channel.id, toMembershipId: me.membershipId });
      return undefined;
    });
    if (refused) throw refused;
  }

  /** Ends one's own link, or one that waits for its code. An administrator may end anybody's. */
  async unlink(actor: PersonActor, accountId: string): Promise<void> {
    await this.work.run(async (ports) => {
      const account = await ports.channels.lockAccount(actor.organizationId, accountId), me = await present(ports, actor);
      if (!account || (account.membershipId !== me.membershipId && me.role !== "admin")) throw gone();
      await endLinks(ports, me, [account], this.clock.now());
    });
  }

  async choose(actor: PersonActor, input: { accountId: string; notify: NotifyChoice } | { quietHours: QuietHours | null }): Promise<void> {
    if ("quietHours" in input) requireQuietHours(input.quietHours);
    await this.work.run(async (ports) => {
      // In a transaction of its own: it locks the membership, and everything else here the channels.
      if ("quietHours" in input) { const { organizationId, membershipId } = await present(ports, actor); return ports.channels.setQuietHours(organizationId, membershipId, input.quietHours); }
      const { account } = await this.own(ports, actor, input.accountId);
      await ports.channels.saveAccount({ ...account, notify: input.notify, updatedAt: this.clock.now() });
    });
  }

  /** A message to this link alone, whatever its person chose. It is also how somebody finds out that an address works again. */
  async test(actor: PersonActor, accountId: string): Promise<void> {
    await this.limitTests(actor.membershipId, accountId).catch((error: unknown) => { throw error instanceof RateLimitError ? tooOften("You just asked for a test. Wait a minute before you ask for another one.", error.retryAfterMs) : error; });
    await this.work.run(async (ports) => {
      const { account, channel } = await this.own(ports, actor, accountId);
      if (!this.works(channel)) throw new ChannelError(`${NAME[channel.kind]} does not work at the moment. Try again later.`, 409);
      await ports.notifyEvent(account.organizationId, { kind: "test", actorUserId: actor.userId, toMembershipId: account.membershipId, detail: account.id });
    });
  }

  /** One's own link, with the channels locked. */
  private async own(ports: ChannelPorts, actor: PersonActor, accountId: string) {
    const account = await ports.channels.lockAccount(actor.organizationId, accountId), me = await present(ports, actor), channel = account && await ports.channels.findById(account.channelId);
    if (!channel || !isPersonal(channel) || account.membershipId !== me.membershipId || account.state !== "linked") throw gone();
    return { account, channel };
  }
  /** Set up and allowed, whether or not it works at the moment. */
  private isOpen(channel: ChannelRecord) { return channelAllowed(this.allowed, channel) && channel.state !== "off" && channel.state !== "closing"; }
  private works(channel: ChannelRecord) { return this.isOpen(channel) && channel.state === "on"; }
}

/**
 * The person as they are now. Asked after the lock where there is one: whoever deactivates somebody ends their links under the same lock, so a link
 * that is made in the same moment is either refused here or ended there.
 */
async function present(ports: Pick<ChannelPorts, "person">, actor: PersonActor): Promise<PersonActor> {
  const now = await ports.person(actor.organizationId, actor.membershipId, actor.surface);
  if (now?.userId !== actor.userId) throw new AuthenticationError();
  return now;
}

/** Ends links and says so in the audit trail, with the account each was for. Their cards lose text and buttons. */
async function endLinks({ channels, audit }: { channels: ChannelRepository; audit: AuditLog }, by: Actor, accounts: readonly AccountRecord[], now: Date) {
  await channels.endLinks(accounts.map(({ id }) => id), now);
  for (const { id, organizationId, channelId, membershipId, externalId, state } of accounts) if (state === "linked") await audit.append(organizationId, by, { action: "channel.unlinked", targetId: id,
    data: { channel: (await channels.findById(channelId))!.kind, channelId, externalId, ...(by.kind === "person" && by.membershipId === membershipId ? {} : { membershipId }) } });
}
/** All links of somebody who leaves. Call it after the membership was changed: whoever links in the same moment then sees that, or is seen here. */
export async function endLinksOf(ports: { channels: ChannelRepository; audit: AuditLog }, by: Actor, organizationId: string, membershipId: string, now: Date) {
  await ports.channels.lockChannel(organizationId, "slack");
  await endLinks(ports, by, await ports.channels.accountsOf(organizationId, [membershipId]), now);
}

/** Whether the code of a link that waits can still be typed. */
const expired = ({ codeSentAt, createdAt }: AccountRecord, now: Date) => now.getTime() - (codeSentAt ?? createdAt).getTime() > CODE_FOR_MS;

function viewOf({ kind, config }: PersonalChannel, working: boolean, link: AccountRecord | undefined, waiting: AccountRecord | undefined, tries: number, now: Date): MyChannelView {
  // A code that was sent and not typed in time is nothing to look at. One that never was sent is: the person waited for it, that day.
  const late = waiting && expired(waiting, now), over = late && ((waiting.codeSentAt && !waiting.problem) || now.getTime() - waiting.createdAt.getTime() > DAY), pending = over ? undefined : waiting;
  const problem = pending ? pending.problem ?? (late ? "gave_up" : null) : link?.problem ?? null;
  const state = tries > MAX_TRIES && pending || tries >= MAX_TRIES && !pending && !link ? "locked" : problem ? "problem" : pending ? pending.codeSentAt ? "code_sent" : "finding" : link ? "linked" : "not_linked";
  return { kind, accountId: link?.id ?? null, pendingId: pending?.id ?? null, state, label: link ? link.label ?? link.externalId : null, pendingLabel: pending ? pending.label ?? pending.pending?.typed ?? null : null, problem,
    notify: link?.notify ?? "needs_me", how: kind === "teams" ? "code_to_bot" : "code_from_us", domains: kind === "email" && Array.isArray(config.domains) ? config.domains.map(String) : [], working };
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function requireQuietHours(quiet: QuietHours | null) {
  if (!quiet) return;
  if (!CLOCK.test(quiet.from) || !CLOCK.test(quiet.to)) throw new ChannelError("Enter both times, such as 22:00 and 07:00.", 400);
  if (quiet.from === quiet.to) throw new ChannelError("Choose two different times.", 400);
  // With a name that this server does not know there would be no quiet hours, and nobody would be told.
  try { new Intl.DateTimeFormat("en", { timeZone: quiet.timeZone }); } catch { throw new ChannelError("This server does not know that time zone. Choose another one.", 400); }
}
