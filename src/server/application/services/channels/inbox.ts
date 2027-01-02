import { randomUUID } from "node:crypto";
import { cardView, type CardFacts, type ClickRefusal } from "../../../domain/card-view";
import { CLICK_MAX_AGE_MS, PRESSES_COUNT, receivesBy, type ChannelRecord, type DeliveryRecord, type Json, type PersonalChannelKind } from "../../../domain/channel-model";
import { CLICK_KEY, type DecisionRefusal, type DecisionRequestRecord } from "../../../domain/decision-model";
import type { JsonValue, OutboxMessageRecord } from "../../../domain/persistence-model";
import { cut, storable } from "../../../../shared/storable";
import type { PersonActor } from "../../ports/actor";
import { CHANNEL_INBOUND_TOPIC, InboundRefused, type Accepted, type ChannelPorts, type Inbound, type SignedRequest } from "../../ports/channels";
import { refusalOf } from "../decisions";
import { factId } from "../event-identity";
import { channelAllowed } from "./channel-config";
import { openChannel, type ChannelWiring, type Decider } from "./wiring";

export type InboxWiring = ChannelWiring & { decisions: Decider;
  /** The channels as this process read them at most ten seconds ago, so a request with an unknown ID costs no query. It never decides whether a press counts. `reload` is for a signature that does not fit. */
  channels: { byId(id: string): Promise<ChannelRecord | undefined>; reload(): Promise<boolean> };
  /** Throws a `RateLimitError` when this outside account pressed too often. */
  limit(channelId: string, externalId: string): Promise<void>;
  /** Counts a request that is refused with `InboundRefused`, for the metric `taskbay_channel_requests_refused_total`. */
  refused(kind: PersonalChannelKind): void };

const LEASE_MS = 60_000;
/** A press that is too old to count, and that could not even be recorded as such, is given up after this many attempts. */
const MAX_ATTEMPTS = 5;
const MAX_RETRY_MS = 30_000;
const MAX_REASON = 1000;
/** As many characters as the column holds. The key of a card is shorter, so only one that fits no card is cut. */
const MAX_ORDERING_KEY = 320;

type Click = Extract<Inbound, { kind: "click" }>;
/** What a card and the audit trail say when the decision service says no. */
const ANSWER: Readonly<Record<DecisionRefusal, ClickRefusal>> = { closed: "already_decided", awaiting_revision: "already_decided", expired: "expired", outdated: "outdated", outcome_not_allowed: "console_only", console_only: "console_only",
  not_found: "not_allowed", not_allowed: "not_allowed", barred: "not_allowed", assigned_elsewhere: "not_allowed", invalid: "failed" };

/** What the key of a press belongs to. */
interface Found {
  channel: ChannelRecord | undefined; delivery: DeliveryRecord | undefined;
  /** The same card, if the press came from where its person is written to, or from where a copy of it lies. Any other place is somebody else's: nothing is sent there, and nothing on the card changes. */
  card: DeliveryRecord | undefined;
  /** Whose press it is: the person of the link, while it is alive and the account that pressed is the one they proved. */
  membershipId: string | undefined;
}
/** `refusal`: it does not count. `person`: they decide with it now. Neither: it was decided before. */
type Seen = Found & { request: DecisionRequestRecord | undefined; refusal?: ClickRefusal; person?: PersonActor };

const isLate = ({ createdAt }: OutboxMessageRecord, now: Date) => now.getTime() - createdAt.getTime() > CLICK_MAX_AGE_MS;
/** Why a card has no buttons, apart from who looks at it. */
function whyClosed({ person, request }: CardFacts, now: Date): ClickRefusal {
  if (!person) return "not_allowed";
  if (request.status === "expired" || (request.status === "pending" && now >= request.expiresAt)) return "expired";
  return request.status === "pending" ? "console_only" : "already_decided";
}

/**
 * What platforms send us: proven and saved at once, acted on by a worker. Until a request is proven it writes and locks nothing. After that it
 * only says that a button was pressed. Whether that counts is decided from what is stored when the worker looks, and by the decision service.
 */
export class ChannelInbox {
  constructor(private readonly wiring: InboxWiring) {}

  private now() { return this.wiring.clock?.now() ?? new Date(); }
  /** How people come in through a channel, and its adapter. Undefined for a channel without buttons, and for one that this release or the operator does not have. */
  private chatOf({ kind }: ChannelRecord) {
    if (kind !== "slack" && kind !== "teams") return undefined;
    const chat = this.wiring.adapters[kind]?.chat;
    return chat && { surface: kind, chat };
  }

  // ---- the web process, or whoever holds an outbound connection

  /**
   * Web: prove, save, answer. Refused for a channel that receives over an outbound connection. When `accept` answers `prove_again`, it reads the
   * channel from the database and proves the request once more with the present settings, one time. If the answer is the same again, the request
   * is refused as a wrong signature is. It never answers "received" for a press that was not saved. Throws a `RateLimitError`, and whatever a
   * database says that cannot be reached.
   */
  async receive(channelId: string, request: SignedRequest): Promise<{ status: number; body: Json | null }> {
    const { adapters, channels, work, refused } = this.wiring;
    // Where no chat is allowed, no stranger can make this process ask the database.
    const listed = Object.values(adapters).some((adapter) => adapter?.chat) ? await channels.byId(channelId) : undefined;
    const way = listed && this.chatOf(listed);
    if (!listed || !way) return { status: 404, body: null };
    try {
      let channel = listed;
      let inbound = await this.prove(channel, request).catch(async (error: unknown) => {
        if (!(error instanceof InboundRefused) || error.status !== 401) throw error;
        // Somebody may have typed a new secret. The list is read again for that, once in ten seconds, however many such requests come.
        await channels.reload();
        const newer = await channels.byId(channelId);
        if (!newer || newer.version === channel.version) throw error;
        channel = newer;
        return this.prove(channel, request);
      });
      if (await this.accept(channel, inbound) !== "saved") {
        const stored = await work.run((ports) => ports.channels.findById(channelId));
        if (!stored) throw new InboundRefused(401);
        inbound = await this.prove(stored, request);
        if (await this.accept(stored, inbound) !== "saved") throw new InboundRefused(401);
      }
      return way.chat.acknowledge(inbound);
    } catch (error) {
      if (!(error instanceof InboundRefused)) throw error;
      refused(way.surface);
      return { status: error.status, body: null };
    }
  }

  /** What a request says, if the platform sent it and this channel takes presses at its address. */
  private async prove(channel: ChannelRecord, request: SignedRequest): Promise<Inbound> {
    const way = this.chatOf(channel);
    if (!way || !PRESSES_COUNT.has(channel.state) || receivesBy(channel.config) !== "address") throw new InboundRefused(403);
    const opened = await openChannel(channel, this.wiring);
    if (typeof opened === "string") throw new InboundRefused(403);
    return way.chat.receive(opened, request, this.now());
  }

  /**
   * The part that both ways in share, for a request that is proven: `heard`, the limit, and the saved press. `channel` is the one that the request
   * was proven with. When the stored one is newer, nothing is written and the answer is `prove_again`: somebody may have replaced the secret
   * because it leaked. Only after `saved` may the platform hear that the request arrived, and an outbound connection acknowledges only then.
   * Throws `InboundRefused` when the channel takes no presses any more, and a `RateLimitError`.
   */
  async accept(channel: ChannelRecord, inbound: Inbound): Promise<Accepted> {
    const { work, limit } = this.wiring, now = this.now();
    const stillFits = async ({ channels }: ChannelPorts) => {
      const stored = await channels.findById(channel.id);
      if (stored?.version !== channel.version) return false;
      if (!PRESSES_COUNT.has(stored.state)) throw new InboundRefused(403);
      return true;
    };
    // Made of the platform's own name for this press, so a repeat has the same one and is stored once.
    const id = inbound.kind === "ignored" ? undefined : factId(CHANNEL_INBOUND_TOPIC, channel.id, inbound.delivery);
    const known = await work.run(async (ports): Promise<Accepted | undefined> => {
      if (!await stillFits(ports)) return "prove_again";
      await ports.channels.heard(channel, now);
      return !id || await ports.outbox.findById(channel.organizationId, id) ? "saved" : undefined;
    });
    if (known || !id || inbound.kind === "ignored") return known ?? "saved";
    // Not before this: neither a repeat nor a proof with a secret that was replaced uses it up for the person it names.
    await limit(channel.id, inbound.externalId);
    const press: Click = storable({ ...inbound, reason: cut(storable(inbound.reason), MAX_REASON).trim() });
    return work.run(async (ports) => {
      if (!await stillFits(ports)) return "prove_again";
      // Two presses on one card are acted on in the order they came.
      await ports.outbox.enqueueOnce({ id, organizationId: channel.organizationId, topic: CHANNEL_INBOUND_TOPIC, aggregateType: "channel", aggregateId: channel.id, orderingKey: cut(press.clickKey, MAX_ORDERING_KEY),
        payloadJson: press as unknown as JsonValue, availableAt: now, attempts: 0, status: "pending", leaseOwner: null, leaseUntil: null, lastError: null, createdAt: now, processedAt: null });
      return "saved";
    });
  }

  // ---- the worker

  /**
   * Worker: act on one saved request. False when there was none. Throws when it could not be acted on, such as without a database: the press is
   * then tried again, until it is too old to count.
   */
  async runOne(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const { work } = this.wiring, owner = randomUUID(), now = this.now();
    const claimed = await work.run(({ outbox }) => outbox.claim(CHANNEL_INBOUND_TOPIC, owner, now, new Date(now.getTime() + LEASE_MS)));
    if (!claimed) return false;
    const { message } = claimed;
    // While this worker lives nobody else takes the press, and tells the person that it came too late, when the decision is about to be stored.
    const heartbeat = setInterval(() => {
      const time = this.now();
      void work.run(({ outbox }) => outbox.renew(message.id, message.organizationId, owner, time, new Date(time.getTime() + LEASE_MS))).catch(() => undefined);
    }, LEASE_MS / 3);
    heartbeat.unref?.();
    try { await this.act(message, owner); }
    catch (error) { await this.putOff(message, owner); throw error; }
    finally { clearInterval(heartbeat); }
    return true;
  }

  /** Three steps, each in a transaction of its own: look, decide, note. A crash between two of them is made good by the next worker, because a press is decided once by its key. */
  private async act(message: OutboxMessageRecord, owner: string) {
    const { work, decisions } = this.wiring, press = message.payloadJson as unknown as Click;
    const seen = await work.run((ports) => this.look(ports, message, press));
    if (seen.person && seen.request) {
      const evidence = { clickId: message.id, channelId: message.aggregateId, externalId: press.externalId };
      seen.refusal = await decisions.decide({ principal: seen.person, requestId: seen.request.id, outcome: press.approve ? "approve" : "reject", rationale: press.reason, expectedRevision: press.revision, idempotencyKey: CLICK_KEY + message.id, evidence })
        .then((result) => result.kind === "decided" ? undefined : result.reason === "expired" ? "expired" : "already_decided", (error: unknown) => {
          const refusal = refusalOf(error);
          if (!refusal) throw error;
          return ANSWER[refusal];
        });
    }
    await work.run((ports) => this.note(ports, message, owner, seen));
  }

  private async find({ channels }: ChannelPorts, { aggregateId }: OutboxMessageRecord, press: Click): Promise<Found> {
    const channel = await channels.findById(aggregateId), delivery = await channels.byClickKey(aggregateId, press.clickKey);
    const account = delivery && await channels.findAccount(delivery.organizationId, delivery.accountId);
    const known = [account?.address, ...delivery?.messages ?? []].some((place) => place && place.conversation === press.message.conversation);
    return { channel, delivery, card: known ? delivery : undefined, membershipId: account?.state === "linked" && account.externalId === press.externalId ? account.membershipId : undefined };
  }

  /** The checks on a saved press, in their order. The first ones tie it to a person. The last ones only explain a refusal well: `decide` checks the same again, under the lock of the request. */
  private async look(ports: ChannelPorts, message: OutboxMessageRecord, press: Click): Promise<Seen> {
    const now = this.now(), { organizationId } = message, found = await this.find(ports, message, press), { channel, card, membershipId } = found;
    const facts = found.delivery && await ports.cardFacts(found.delivery, now), seen: Seen = { ...found, request: facts?.request };
    const no = (refusal: ClickRefusal): Seen => ({ ...seen, refusal });
    // First of all, because after a crash the others would say that somebody had decided already, or that it came too late.
    if (await ports.decisionByKey(organizationId, CLICK_KEY + message.id)) return seen;
    if (isLate(message, now)) return no("late");
    const way = channel && PRESSES_COUNT.has(channel.state) && channelAllowed(this.wiring.allowed, channel) ? this.chatOf(channel) : undefined;
    if (!way) return no("channel_off");
    if (!card || !facts) return no("unknown_card");
    if (!membershipId) return no("not_linked");
    const person = await ports.person(organizationId, membershipId, way.surface);
    if (!person) return no("not_allowed");
    if (press.revision !== card.revision || press.revision !== facts.request.currentRevision) return no("outdated");
    // Why this person may not approve is left to `decide`, because a part in the work or an assignment does not keep them from saying no.
    const view = cardView({ ...facts, person: facts.person && { why: null } }, { shows: (text) => way.chat.shows(text), origin: this.wiring.origin, now });
    return view.decide ? { ...seen, person } : no(whyClosed(facts, now));
  }

  /** The end of a press, all of it or nothing: on record, the card of the person who pressed first in line, and the row done. */
  private async note(ports: ChannelPorts, message: OutboxMessageRecord, owner: string, { channel, card, membershipId, request, refusal }: Seen) {
    const now = this.now(), { id, organizationId, aggregateId } = message, press = message.payloadJson as unknown as Click;
    // The stored decision has the last word. Another worker may have made it, when this one was thought to be gone.
    const decided = await ports.decisionByKey(organizationId, CLICK_KEY + id);
    if (decided) await ports.notifyEvent(organizationId, { kind: "approval.recorded", subjectId: decided.requestId, taskId: request?.taskId, toMembershipId: decided.reviewerMembershipId, detail: `${channel?.kind}:${decided.outcome}` });
    else if (refusal) await ports.audit.append(organizationId, this.wiring.as, { action: "channel.click_refused", targetId: request?.id ?? aggregateId, eventKey: CLICK_KEY + id, agentId: request?.agentId, taskId: request?.taskId,
      data: { refusal, channel: channel?.kind ?? null, channelId: aggregateId, clickId: id, externalId: press.externalId, outcome: press.approve ? "approve" : "reject", ...(membershipId ? { membershipId } : {}) } });
    else throw new Error("A press was neither decided nor refused.");
    if (card) await ports.channels.answered(card.id, decided ? null : refusal!, press.message, now);
    if (!await ports.outbox.finish(id, organizationId, owner, now, { status: "processed", availableAt: now, processedAt: now, lastError: null })) throw new Error("Lease lost before completion.");
  }

  /** After a fault that may pass. Later presses on the same card wait behind it. */
  private async putOff(message: OutboxMessageRecord, owner: string) {
    const { work } = this.wiring, { id, organizationId, attempts } = message, now = this.now(), over = attempts >= MAX_ATTEMPTS && isLate(message, now);
    // By itself, because whatever goes wrong here as well, the press has to end.
    if (over) await work.run(async (ports) => {
      const press = message.payloadJson as unknown as Click, { card } = await this.find(ports, message, press);
      if (card) await ports.channels.answered(card.id, await ports.decisionByKey(organizationId, CLICK_KEY + id) ? null : "failed", press.message, now);
    }).catch(() => undefined);
    await work.run(({ outbox }) => outbox.finish(id, organizationId, owner, now, over ? { status: "failed", availableAt: now, processedAt: null, lastError: "The press could not be acted on, or recorded as too late." }
      : { status: "pending", availableAt: new Date(now.getTime() + Math.min(MAX_RETRY_MS, 1000 * 2 ** (attempts - 1))), processedAt: null, lastError: "The press could not be acted on; retry scheduled." }));
  }
}
