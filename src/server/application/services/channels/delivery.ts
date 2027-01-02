import { randomUUID } from "node:crypto";
import { storable } from "../../../../shared/storable";
import { cardView, type CardFacts, type CardView } from "../../../domain/card-view";
import { ASSIGNED_TEXT, wants, type AccountRecord, type Address, type ChannelRecord, type DeliveryRecord, type PersonalChannelKind, type ProblemCode } from "../../../domain/channel-model";
import type { JsonValue } from "../../../domain/persistence-model";
import type { ChannelAdapter, ChannelPorts, Notice, OpenChannel, Sent, Settlement } from "../../ports/channels";
import { eventDigest } from "../event-identity";
import { sendCode } from "./code-delivery";
import { ASKS_TO_DECIDE, noticeOf } from "./notice";
import { REPAIR_MS, settlementOf, together } from "./settlement";
import { tellAdministrators } from "./tell";
import { openChannel, type ChannelWiring } from "./wiring";

/** How long a worker has for one message. All its calls together end a while before that, so that there is time to write down what became of them. */
const LEASE_MS: Readonly<Record<PersonalChannelKind, number>> = { slack: 60_000, teams: 60_000, email: 180_000 };
const TO_SETTLE_MS = 15_000;
/** Cards that are looked at together, and how often that is done in one go. An open card is looked at again after five minutes. */
const LOOK = 200, LOOKS = 25, LOOK_AGAIN_MS = 5 * 60_000;
/** So many people in a row whose messages are refused, and not all about one thing, and it is the channel. */
const REFUSED_PEOPLE = 3, REFUSED_THINGS = 2;

export type DeliveryWiring = ChannelWiring & {
  /** Whether a press could reach us, as far as the settings say. The button of a test message is there only then. */
  hears(channel: ChannelRecord): boolean;
  /** A fault of our own, for the log. Never the message of the error: it can hold what somebody wrote. */
  fault(kind: PersonalChannelKind, error: unknown): void };

/** A message that is not sent any more. */
type Ended = Settlement["row"];
const NOT_NEEDED: Ended = { status: "skipped", errorCode: null }, TOO_LATE: Ended = { status: "failed", errorCode: "gave_up" };
/** One message and what it is about, read just before it is sent. */
type Read = { delivery: DeliveryRecord; ended: Ended } | { delivery: DeliveryRecord; facts: CardFacts } | { delivery: DeliveryRecord; notice: Notice; /** The approval that it asks somebody to decide. */ asks: string | null } | { delivery: DeliveryRecord };
interface Job { channel: ChannelRecord; account: AccountRecord; messages: Read[] }

/** What a card shows, as a mark that changes with it. */
const markOf = (view: CardView) => eventDigest(JSON.parse(JSON.stringify(view)) as JsonValue);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends what waits, and corrects what is out. */
export class ChannelDelivery {
  constructor(private readonly wiring: DeliveryWiring) {}
  private now() { return this.wiring.clock?.now() ?? new Date(); }

  /**
   * One message of a kind: take it, read everything again, call the platform outside the transaction, settle. False when there was none. `claimed`
   * is called as soon as it has one. `signal` ends the call; what was sent is still written down.
   */
  async runOne(kind: PersonalChannelKind, signal: AbortSignal, claimed?: () => void): Promise<boolean> {
    const adapter = this.wiring.adapters[kind];
    if (!adapter) return false;
    const owner = randomUUID(), now = this.now();
    const rows = await this.wiring.work.run(({ channels }) => channels.claim(kind, owner, now, new Date(now.getTime() + LEASE_MS[kind]), { pace: adapter.pace, notices: adapter.noticesPerMessage }));
    if (!rows.length) return false;
    claimed?.();
    const settle = await this.attempt(adapter, rows, signal);
    await this.keep((ports) => settle(ports, owner));
    return true;
  }

  /** What the call did has to be written down, or the message goes out twice. So a database that is away for a moment is asked again. */
  private async keep(work: (ports: ChannelPorts) => Promise<void>) {
    for (let wait = 250; ; wait *= 2) try { return await this.wiring.work.run(work); } catch (error) { if (wait > 4000) throw error; await pause(wait); }
  }

  /** Everything but the last step, which it returns. */
  private async attempt(adapter: ChannelAdapter, rows: readonly DeliveryRecord[], signal: AbortSignal): Promise<(ports: ChannelPorts, owner: string) => Promise<void>> {
    const { kind } = adapter;
    /** A fault of our own ends this attempt, and says nothing about the platform. */
    const safely = async <T>(work: () => Promise<T>, mayHaveArrived: boolean) => { try { return await work(); } catch (error) { this.wiring.fault(kind, error); return { kind: "retry", code: "internal", mayHaveArrived } as const; } };
    const limit = AbortSignal.any([signal, AbortSignal.timeout(LEASE_MS[kind] - TO_SETTLE_MS)]);
    let job: Job | undefined, mark: string | undefined, address: Address | null = null;
    const call = async (): Promise<Sent | undefined> => {
      job = await this.read(adapter, rows);
      const { channel, account } = job, left = job.messages.filter((message) => !("ended" in message)), [first] = left;
      if (!first) return undefined;
      const opened = await openChannel(channel, this.wiring);
      if (typeof opened === "string") return { kind: "broken", code: opened, checkShows: true };
      if (first.delivery.kind === "code") return safely(async () => sendCode(this.wiring, adapter, opened, first.delivery, limit), true);
      const card = "facts" in first ? this.draw(adapter, first.facts) : undefined, { chat } = adapter;
      mark = card && markOf(card);
      if (card && first.delivery.messages.length) return together(await Promise.all(first.delivery.messages.map((copy) => safely(() => chat!.update(opened, copy, card, limit), true))));
      address = account.address;
      if (!address) {
        const found = await safely(() => this.find(adapter, opened, account, limit), false);
        if (found.kind !== "located") return found;
        address = storable(found.address);
      }
      const to = address;
      return safely(() => card ? chat!.post(opened, to, card, limit) : adapter.notify(opened, to, left.flatMap((message) => "notice" in message ? [message.notice] : []), limit), true);
    };
    const result = await safely(call, false);
    return async (ports, owner) => {
      const now = this.now(), { channel, account } = job ?? {}, { channels } = ports;
      for (const message of job?.messages ?? []) if ("ended" in message) await channels.settle(owner, message.delivery, { row: message.ended }, now);
      if (!result) return;
      const left = job ? job.messages.flatMap((message) => "ended" in message ? [] : [message.delivery]) : rows;
      for (const [index, delivery] of left.entries()) {
        const { settlement, tell } = settlementOf(result.kind === "sent" && result.message ? { kind: "sent", message: storable(result.message) } : result, { delivery, mark, linkProblem: account?.problem ?? null, channel: channel ?? NO_CHANNEL,
          ours: !channel || signal.aborted || (result.kind === "retry" && result.code === "internal") }, now);
        // Several notices of one mail share its answer. What it says about the channel and the person is written once.
        const { held, noted } = await channels.settle(owner, delivery, index ? { row: settlement.row } : { ...settlement, ...(address && !account?.address ? { account: { address, ...settlement.account } } : {}) }, now);
        if (index || !channel || !account) continue;
        if (tell === "person" && held) await ports.notifyEvent(channel.organizationId, { kind: "channel.unreachable", subjectId: channel.id, toMembershipId: account.membershipId, detail: settlement.row.errorCode ?? undefined });
        if (tell === "broken" && noted) await tellAdministrators(ports, this.wiring.as, channel, settlement.channel!.problem!);
        // Several messages may arrive at the same moment, and it was repaired once.
        if (tell === "restored" && noted) await ports.audit.append(channel.organizationId, this.wiring.as, { action: "channel.restored", targetId: channel.id, eventKey: `channel.restored:${channel.id}:${channel.stateSince.toISOString()}`, data: { channel: channel.kind } });
        if (held && settlement.row.status === "failed" && settlement.row.errorCode === "message_refused") await this.stopRefused(ports, channel, now);
      }
    };
  }

  /** Several people in a row whose messages are refused for a reason that the adapter does not know: then it is not about them. The next messages wait. */
  private async stopRefused(ports: ChannelPorts, channel: ChannelRecord, now: Date) {
    const { people, things } = await ports.channels.refusedInARow(channel.id), problem: ProblemCode = "messages_refused";
    if (people < REFUSED_PEOPLE || things < REFUSED_THINGS) return;
    if (await ports.channels.setState(channel, ["on"], "broken", { problem, checkAt: new Date(now.getTime() + REPAIR_MS.hidden) }, now) && channel.problem !== problem) await tellAdministrators(ports, this.wiring.as, channel, problem);
  }

  private draw(adapter: ChannelAdapter, facts: CardFacts): CardView {
    return cardView(facts, { shows: adapter.chat!.shows, origin: this.wiring.origin, now: this.now() });
  }
  /** Where a linked account is written to now. Another account is never written to, whatever the platform says. */
  private async find(adapter: ChannelAdapter, opened: OpenChannel, { externalId }: AccountRecord, limit: AbortSignal) {
    const found = await adapter.locate(opened, externalId!, limit);
    return found.kind === "located" && found.externalId !== externalId ? { kind: "unreachable", code: "person_gone" } as const : found;
  }

  /** Everything as it is now, in one transaction. */
  private read(adapter: ChannelAdapter, rows: readonly DeliveryRecord[]): Promise<Job> {
    return this.wiring.work.run(async (ports) => {
      const { organizationId, channelId, accountId } = rows[0]!, now = this.now();
      const channel = (await ports.channels.findById(channelId))!, account = (await ports.channels.findAccount(organizationId, accountId))!;
      const messages: Read[] = [];
      for (const delivery of rows) messages.push(await this.readOne(ports, adapter, { channel, account, delivery, now }));
      // In one mail an approval has one line, and the newest says what matters now.
      const newest = new Map(messages.flatMap((message) => "asks" in message && message.asks ? [[message.asks, message] as const] : []));
      return { channel, account, messages: messages.map((message) => "asks" in message && message.asks && newest.get(message.asks) !== message ? { delivery: message.delivery, ended: NOT_NEEDED } : message) };
    });
  }
  private async readOne(ports: ChannelPorts, adapter: ChannelAdapter, { channel, account, delivery, now }: { channel: ChannelRecord; account: AccountRecord; delivery: DeliveryRecord; now: Date }): Promise<Read> {
    const out = delivery.messages.length > 0, ended = (row: Ended) => ({ delivery, ended: row }), over = now >= delivery.giveUpAt;
    // Changed since it was taken: another message may have found out that nothing works.
    if (channel.state !== "on" && !(channel.state === "closing" && out)) return ended(out || !["closing", "off"].includes(channel.state) ? { status: "pending", countAttempt: false } : NOT_NEEDED);
    // Twice it may have arrived, and both times nobody was there to hear the answer.
    if (!out && delivery.errorCode === "gave_up") return ended({ status: "failed", errorCode: "unclear" });
    if (delivery.kind === "code") return account.state !== "pending" ? ended(NOT_NEEDED) : over ? ended(TOO_LATE) : { delivery };
    if (delivery.kind === "card") {
      const facts = adapter.chat && await ports.cardFacts(delivery, now);
      if (!facts) return ended(NOT_NEEDED);
      if (out) return { delivery, facts };
      const { request, person } = facts;
      // The approval page shows the version of now, and a person who cannot do anything needs no message.
      if (!person || account.notify === "off" || facts.revision !== request.currentRevision || !["pending", "expired"].includes(request.status) || person.why === ASSIGNED_TEXT) return ended(NOT_NEEDED);
      return request.status === "expired" || now >= request.expiresAt || over ? ended(TOO_LATE) : { delivery, facts };
    }
    const found = await ports.notice(delivery);
    if (!found?.stillUseful || (found.kind !== "test" && !wants(account.notify, found.kind))) return ended(NOT_NEEDED);
    if (found.kind === "channel.broken" && !(found.subjectId && (await ports.channels.findById(found.subjectId))?.problem)) return ended(NOT_NEEDED);
    // Exchange slows down the whole mailbox after several refused addresses. Only a test tries such an address again.
    if (channel.kind === "email" && account.problem && found.kind !== "test") return ended({ status: "failed", errorCode: account.problem });
    return over ? ended(TOO_LATE) : { delivery, asks: ASKS_TO_DECIDE.has(found.kind) ? found.subjectId : null, notice: noticeOf(delivery.id, found, { origin: this.wiring.origin, chat: Boolean(adapter.chat), probe: found.kind === "test" && Boolean(adapter.chat) && this.wiring.hears(channel) }) };
  }

  /**
   * Compares cards that are out with what they should show, and refreshes the ones that differ. No network. Returns how many differed. This is what
   * takes a card back after somebody lost access, and what corrects one whose event was lost.
   */
  async lookAgain(): Promise<number> {
    let differ = 0;
    for (let look = 0; look < LOOKS; look++) {
      const now = this.now(), rows = await this.wiring.work.run(({ channels }) => channels.lookAgain(new Date(now.getTime() - LOOK_AGAIN_MS), LOOK, now));
      const channels = new Map<string, ChannelRecord | undefined>();
      for (const row of rows) {
        if (!channels.has(row.channelId)) channels.set(row.channelId, await this.wiring.work.run((ports) => ports.channels.findById(row.channelId)));
        if (!await this.differs(row, channels.get(row.channelId))) continue;
        await this.wiring.work.run((ports) => ports.channels.refresh(row.id, this.now()));
        differ++;
      }
      if (rows.length < LOOK) break;
    }
    return differ;
  }
  private async differs(row: DeliveryRecord, channel: ChannelRecord | undefined): Promise<boolean> {
    const adapter = channel && channel.kind !== "webhook" ? this.wiring.adapters[channel.kind] : undefined;
    if (!channel || !adapter?.chat) return false;
    try {
      const facts = await this.wiring.work.run((ports) => ports.cardFacts(row, this.now()));
      // While a channel is broken or checked nothing can be changed there, and once it can, presses count again.
      const back = channel.state === "broken" || channel.state === "checking";
      return facts !== undefined && markOf(this.draw(adapter, back ? { ...facts, channel: { ...facts.channel, takesPresses: true } } : facts)) !== row.shown;
    } catch (error) {
      // One card that cannot be read holds up no other.
      this.wiring.fault(adapter.kind, error);
      return false;
    }
  }
}

/** When nothing could be read, nothing is known about the channel, and nothing is written about it. */
const NO_CHANNEL: Pick<ChannelRecord, "version" | "state" | "failures" | "problem"> = { version: 0, state: "on", failures: 0, problem: null };
