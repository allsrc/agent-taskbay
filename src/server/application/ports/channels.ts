import type { CardFacts, CardView, ClickRefusal } from "../../domain/card-view";
import type { AccountRecord, Address, ChannelKind, ChannelRecord, ChannelState, DeliveryRecord, Json, MessageRef, NotifyChoice, PersonalChannelKind, ProblemCode, QuietHours, Sealed, ShareAction, WaitReason } from "../../domain/channel-model";
import type { DecisionOutcome, DecisionRisk } from "../../domain/decision-model";
import type { NotificationEvent, NotificationRecord } from "../../domain/notification-model";
import type { OutboxMessageRecord } from "../../domain/persistence-model";
import type { PersonActor, Surface } from "./actor";
import type { AuditLog } from "./audit-log";
import type { OutboxRepository } from "./persistence";

/** Saved presses, and what else a platform sends us. */
export const CHANNEL_INBOUND_TOPIC = "channel.inbound";

// ---- one platform

/**
 * Settings and opened secret for one job. Built for the job and dropped after it. One adapter works for the channels of every organization, so
 * whatever it keeps for the next job, such as a token it fetched or a connection to a mail server, belongs to this channel and this `version`,
 * and is never used with another. Every change that somebody makes to the settings or the secret raises it, so it counts from the next job on.
 * Sealing the same secret with another key does not, and what `check` found does not either: the names in `FOUND_NAMES` are read from `config`
 * each time.
 */
export interface OpenChannel {
  readonly id: string;
  /** Of the settings and the secret this job works with. A late answer about older ones changes nothing. */
  readonly version: number;
  readonly config: Json; readonly secret: Json;
  /** The address of Taskbay, for people. */
  readonly origin: string;
}
export type Failed =
  /** The platform asked us to wait. */
  | { kind: "later"; afterMs: number }
  /** No answer, or a fault that passes. */
  | { kind: "retry"; code: ProblemCode; mayHaveArrived: boolean }
  /** This person cannot be reached here, or gets no more codes for now. Only for a new message or a `locate`. */
  | { kind: "unreachable"; code: ProblemCode }
  /** Nobody can: the token, the app or the server. `checkShows`: `check` fails as well while it lasts. */
  | { kind: "broken"; code: ProblemCode; checkShows: boolean }
  /** The conversation is gone: forget the address and ask `locate` again. Only for a new message. */
  | { kind: "moved" }
  /** This one message, for good. */
  | { kind: "refused"; code: ProblemCode };
/** `message` is null where a message cannot be changed later, as with email. */
export type Sent = { kind: "sent"; message: MessageRef | null } | Failed;
/** The answer to a change. A message whose conversation is gone is gone with it: that says nothing about where the next new message goes, so the address stays. */
export type Changed = Exclude<Sent, { kind: "moved" } | { kind: "unreachable" }>;

/**
 * Everything of a person or an agent in `title`, `detail` and the values of `facts` has been through `oneLine` already, so each of them may hold
 * pairs of U+2068 and U+2069. An adapter keeps them, and shortens with the same function, `oneLine(text, max)`. Any other way may lose the second
 * one of a pair, and then a name that is written from right to left turns our words around.
 */
export interface Notice {
  id: string; title: string;
  /** Text from a person or an agent: null unless the agent's switch allows it, and always null for a channel without `chat`. */
  detail: string | null;
  facts: ReadonlyArray<readonly [label: string, value: string]>;
  url: string;
  /** Draw a button that only sends us a request. */
  probe?: true;
}
export interface Located { kind: "located"; externalId: string; address: Address; label: string }
export interface SignedRequest { header(name: string): string | null; body: Uint8Array }

/**
 * Translates between Taskbay and one platform. It sees no requests, people or grants, so it cannot decide anything. It never repeats a call by
 * itself. Its answers hold codes of ours only. A code says less than the platform did, so the platform's own name or number of an error goes into
 * the log of the process. Its sentence never does, because platforms repeat the address or the conversation of the call in it. Nothing else of a
 * call or a request belongs there, also when it was refused: no secret, click key, address, reason or other text.
 */
export interface ChannelAdapter {
  readonly kind: PersonalChannelKind;
  /**
   * Chat 1, email 20. One message has to hold them all, each with its link, however long their texts are, because one answer counts for every one.
   * What does not fit must not count as sent, so this is a number that always fits.
   */
  readonly noticesPerMessage: number;
  /** The shortest time between two calls that post, and between two that update, for the whole channel. */
  readonly pace: { readonly postMs: number; readonly updateMs: number };
  /**
   * Whether the settings work. `config` holds only what the check found, such as the workspace, under the names in `FOUND_NAMES`; they are
   * added to the stored settings. The adapter compares: when `channel.config` names another workspace than the one it
   * found, the answer is `broken`, code `other_workspace`, with `checkShows`. Links and cards belong to the stored one.
   */
  check(channel: OpenChannel, signal: AbortSignal): Promise<{ kind: "ok"; config: Json } | Failed>;
  /**
   * Finds an outside account and opens a conversation with it. `who`: what a person typed, or the `externalId` of an earlier answer, which must
   * find the same account again: after `moved` nothing else is known. For Teams it is always an Entra object ID.
   */
  locate(channel: OpenChannel, who: string, signal: AbortSignal): Promise<Located | Failed>;
  notify(channel: OpenChannel, address: Address, notices: readonly Notice[], signal: AbortSignal): Promise<Sent>;
  readonly chat?: ChatAdapter;
}
export interface ChatAdapter {
  /**
   * Whether this text fits in one block of a card and is shown unchanged. An adapter that cannot promise the direction that `post` asks for
   * answers false for a text in which a line starts with anything but a letter, because such a line is turned around in the wrong one.
   */
  shows(text: string): boolean;
  /** Draws every text in a paragraph of its own, whose direction comes from the text, as with dir="auto", and never from the page or the interface. */
  post(channel: OpenChannel, address: Address, card: CardView, signal: AbortSignal): Promise<Sent>;
  /**
   * Answers with the same reference. Draws every text as `post` does, in the direction of the text. When the message, its conversation or the person
   * in it is gone, the change is over: `refused`, code `message_gone`.
   */
  update(channel: OpenChannel, message: MessageRef, card: CardView, signal: AbortSignal): Promise<Changed>;
  /**
   * Proves where a request came from and reads it. Throws `InboundRefused`, also when a value it compares with is empty. A press in a group, where
   * others read along, is refused or `ignored`. Every other proven press is passed on, whoever pressed and whatever the message: whether it counts
   * is decided from what is stored.
   */
  receive(channel: OpenChannel, request: SignedRequest, now: Date): Promise<Inbound>;
  /** The answer to the platform: "received", never a result. */
  acknowledge(inbound: Inbound): { status: number; body: Json | null };
  /**
   * For a channel that receives over an outbound connection. Holds it until `signal` is aborted (then `retry`, code `stopped`) or it cannot be
   * kept, and by itself replaces a connection that the platform recycles, without a gap. A login that is refused ends it at once, as `broken`.
   * `received` gets everything that `receive` would read, also what is `ignored`, because it proves the way in. Each of
   * these is acknowledged only after the answer `saved`, and never after `prove_again` or an error. `up` is told once the platform has greeted us,
   * not when the connection opens, and again whenever that changes: `false` when the connection is lost, also if the adapter makes another by
   * itself. Replacing one changes nothing.
   */
  listen?(channel: OpenChannel, on: { up(connected: boolean): Promise<void>; received(inbound: Inbound): Promise<Accepted> }, signal: AbortSignal): Promise<Failed>;
}
/**
 * 401: the proof does not fit. Somebody may have typed a new secret, so the channel is read again before the request is refused for good. 403: the
 * proof is fine, but it is for another app or workspace, or from a group. 400: it cannot be read.
 */
export class InboundRefused extends Error { constructor(readonly status: 400 | 401 | 403) { super("Refused."); } }
/** What is saved. It never holds a token, a trigger or a reply address. `delivery` is the platform's own name for this request: the same for a repeat, another for a second press. */
export type Inbound =
  | { kind: "click"; delivery: string; externalId: string; clickKey: string; revision: number; approve: boolean; reason: string; message: MessageRef }
  /** Proven, and nothing to do: the button of a test, or something we do not use. */
  | { kind: "ignored" };
/**
 * What became of a proven request. `saved`: it is stored, or there was nothing to store, and the platform may hear that it arrived. `prove_again`:
 * nothing was written, because somebody saved the channel after it was proven, and its secret may be another one now. It must not be acknowledged.
 */
export type Accepted = "saved" | "prove_again";
/** `undefined`: this release, or this installation, does not have it. */
export type Adapters = Readonly<Record<PersonalChannelKind, ChannelAdapter | undefined>>;

// ---- database

export type NewDelivery = Pick<DeliveryRecord, "organizationId" | "channelId" | "accountId" | "kind" | "notificationId" | "requestId" | "revision" | "availableAt" | "giveUpAt"> & {
  /** Why `availableAt` is later than now, for the people who look at it. */
  waits?: WaitReason };
/** One linked account, as the fan-out needs it. */
export interface Destination { accountId: string; channelId: string; kind: PersonalChannelKind; membershipId: string; notify: NotifyChoice; quietHours: QuietHours | null }
/** What one job learned about a whole channel. */
export interface ChannelNote {
  /** Of the settings that the job opened. When they changed meanwhile, or the state is not one of `from`, only the pauses below are kept. */
  version: number;
  state?: { from: readonly ChannelState[]; to: Exclude<ChannelState, "off"> };
  problem?: ProblemCode | null; failures?: number; checkAt?: Date;
  /** No new message, and no update, before this time. The later of this and what is stored wins. The card of a person who pressed may still go one step (`pace.updateMs`) before `updateAfter`. */
  postAfter?: Date; updateAfter?: Date;
}
/** What one attempt changes. Written in the order channel, account, row. */
export interface Settlement {
  row: { status: "sent" | "pending" | "failed" | "skipped"; shown?: string;
    /** The message that the attempt was about, whenever it is known: also after an update, and after a call without an answer. A known one is not added twice. */
    message?: MessageRef; availableAt?: Date;
    /** False: this attempt does not count. */
    countAttempt?: boolean; errorCode?: ProblemCode | null };
  channel?: ChannelNote;
  account?: { problem?: ProblemCode | null; address?: Address | null };
}
/** `held`: the job still had the row. `noted`: what it learned about the channel was written, so whoever changed the state tells the administrators. */
export interface Settled { held: boolean; noted: boolean }
/** What administrators see about one channel, in numbers. */
export interface ChannelCounts {
  linked: number;
  /**
   * Messages and changes that wait to be sent. While a channel is being turned off only changes of cards that are out. Once it is off only what a
   * worker is sending right now: a card that still should change stays as it is until the channel is on again.
   */
  waiting: number;
  notSent: number;
  /** Cards on the platform that belong to an open approval. */
  openCards: number;
}
export interface ToldRow { name: string; kind: PersonalChannelKind;
  /** The version on the card. Null for a notice, which names none: so it is with email. */
  revision: number | null; status: DeliveryRecord["status"];
  /** When it first went out. With a `dueAt` as well it is out and waits for a change; without this it never was sent. */
  sentAt: Date | null;
  /** When it, or its change, is sent next. Null when nothing waits, and while the channel is off. */
  dueAt: Date | null; errorCode: ProblemCode | null }
export interface NotSentRow { id: string; name: string; what: string; errorCode: ProblemCode | null; at: Date }

/**
 * Settings, links and messages. Every method runs in the caller's transaction. Whatever changes settings, a link or a message first locks all
 * channels of the organization, and holds them until that transaction ends. So these methods may follow each other in one transaction in any
 * order, as long as they are about one organization, and no two transactions wait for each other for ever. Keep such a transaction short:
 * nothing is sent in the meantime.
 *
 * `heard`, `claim`, `claimCheck`, `lookAgain`, `deleteOld` and the three methods of the listener lock less. They come first in their
 * transaction, and none of the others may follow them. `claim`, `claimCheck`, `claimListener`, `lookAgain` and `deleteOld` go over every
 * organization and wait for nobody: what somebody else holds is left for the next round, so an empty answer does not mean that nothing is there.
 */
export interface ChannelRepository {
  list(organizationId: string): Promise<ChannelRecord[]>;
  /** Of every organization. The loops and the public route read it through the list in `runtime/channels/list.ts`. */
  all(): Promise<ChannelRecord[]>;
  find(organizationId: string, kind: ChannelKind): Promise<ChannelRecord | undefined>;
  findById(id: string): Promise<ChannelRecord | undefined>;
  counts(organizationId: string, now: Date): Promise<ReadonlyMap<string, ChannelCounts>>;
  /** Before `save`: nobody else changes the channel until the transaction ends. Undefined when this kind was never set up. */
  lockChannel(organizationId: string, kind: ChannelKind): Promise<ChannelRecord | undefined>;
  /**
   * A person's change of the settings, or of on and off. The record comes from `lockChannel` in the same transaction, because everything in it is
   * written, also what a worker notes without raising `version`: `state`, `problem`, `heardAt`, `checkAt` and what a check found. `version` 0 is a
   * new channel. Undefined, and nothing is written, when somebody else saved first.
   */
  save(channel: ChannelRecord): Promise<ChannelRecord | undefined>;
  /** The same secret, sealed with another key. Nothing else changes, not even `version`. False when `from` is not what is stored any more. */
  reseal(id: string, from: Sealed, to: Sealed): Promise<boolean>;
  /**
   * What the worker found out. Nothing happens when the settings are not the ones the job opened, or the state is not one of `from`. `found` is
   * what `check` answered as `config`: it is added to the settings, and what an administrator typed stays. To `off` a channel goes with `endClosing`.
   */
  setState(channel: Pick<ChannelRecord, "id" | "version">, from: readonly ChannelState[], to: Exclude<ChannelState, "off">, changes: { problem?: ProblemCode | null; failures?: number; checkAt?: Date | null; checkedAt?: Date; found?: Json }, now: Date): Promise<boolean>;
  /** Notes a request that was proven with these settings; nothing when they changed since. After the first one only its age changes, at most once a minute, and no request waits for that. */
  heard(channel: Pick<ChannelRecord, "id" | "version">, now: Date): Promise<void>;
  /** A channel of one of these kinds whose check is due, for one worker until `leaseUntil`. */
  claimCheck(kinds: readonly PersonalChannelKind[], now: Date, leaseUntil: Date): Promise<ChannelRecord | undefined>;
  /** Turning off: wakes every card that is out so it loses its buttons, and gives up what never was sent. Returns how many cards have to change. */
  withdraw(id: string, now: Date): Promise<number>;
  /**
   * The step from `closing` to `off`. `ChannelHealth` takes it, and `ChannelSettings` for a channel that the operator does not allow any more,
   * because no worker looks at it. There is no other. A webhook has no cards and no checks, so it is never
   * `closing`: `save` turns it `off` in one step, and refuses `closing` for it. What never was sent is given up, except what a worker is
   * sending right now: `settle` gives that up, or keeps the message that arrived. False when the channel is not closing, or its settings changed.
   */
  endClosing(channel: Pick<ChannelRecord, "id" | "version">, now: Date): Promise<boolean>;
  /** Forgets settings, secret and links, and every message that is out. Only from `off`. Returns how many links ended, undefined when it was not off. */
  forget(id: string, now: Date): Promise<number | undefined>;

  /** Takes the one right to listen for a channel that is `on` or `waiting` and receives over an outbound connection. */
  claimListener(kind: PersonalChannelKind, owner: string, now: Date, leaseUntil: Date): Promise<ChannelRecord | undefined>;
  /** Keeps that right and notes whether the connection is up. False: stop listening. Somebody else has it, the settings changed, or the channel was turned off. */
  holdListener(channel: Pick<ChannelRecord, "id" | "version">, owner: string, connected: boolean, now: Date, leaseUntil: Date): Promise<boolean>;
  releaseListener(id: string, owner: string): Promise<void>;

  findAccount(organizationId: string, id: string): Promise<AccountRecord | undefined>;
  /** Before `saveAccount`: nobody else changes a link until the transaction ends, so that saving cannot bring back one that was ended meanwhile. `link`, `endLinks` and `settle` may follow. */
  lockAccount(organizationId: string, id: string): Promise<AccountRecord | undefined>;
  /** Pending and linked ones of these members. */
  accountsOf(organizationId: string, membershipIds: readonly string[]): Promise<AccountRecord[]>;
  /** What a member chose the last time they were linked here, undefined if never. */
  lastChoice(channelId: string, membershipId: string): Promise<NotifyChoice | undefined>;
  /** How often a member asked for a code here since then, and typed a wrong one, over all their links: whoever starts again gets no more tries. `lastCodeAt`: when the last code went out. */
  triesToLink(channelId: string, membershipId: string, since: Date): Promise<{ count: number; lastCodeAt: Date | null }>;
  saveAccount(account: AccountRecord): Promise<void>;
  /** Ends the person's present link and makes the pending one the link. "taken": the outside account is linked to somebody else. */
  link(pendingId: string, found: { externalId: string; address: Address | null; label: string }, now: Date): Promise<"linked" | "taken" | "gone">;
  /** Ends links and pending ones, and refreshes their cards. Returns how many ended. */
  endLinks(accountIds: readonly string[], now: Date): Promise<number>;
  quietHours(organizationId: string, membershipId: string): Promise<QuietHours | null>;
  setQuietHours(organizationId: string, membershipId: string, quiet: QuietHours | null): Promise<void>;
  /** Linked accounts of these people on channels that are `on`, `waiting`, `checking` or `broken`, email ones with a problem left out. One query. */
  destinations(organizationId: string, membershipIds: readonly string[]): Promise<Destination[]>;

  /**
   * Adds messages; an existing one that never was sent and does not wait any more is woken up again, unless it may have arrived. Adds nothing for
   * a channel that is `closing` or `off` by now. Returns the accounts that have it already, or are being sent it. One that still waits is not among
   * them: when it goes out it says what is true then, so nobody needs a second message about it.
   */
  plan(deliveries: readonly NewDelivery[], now: Date): Promise<ReadonlySet<string>>;
  /** For each account, when its card number `MAX_CARDS_PER_HOUR` for this agent, counted backwards, was or will be sent. Accounts with fewer are left out. */
  busyWith(agentId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
  /** The cards of a request, or of links, have to be compared with the present again. */
  refreshRequest(organizationId: string, requestId: string, now: Date): Promise<number>;
  /** After a link ended. Cards of closed approvals go behind everything else. */
  refreshAccounts(accountIds: readonly string[], now: Date): Promise<number>;
  /** One card that differs from what it should show. */
  refresh(deliveryId: string, now: Date): Promise<void>;
  /**
   * Cards that are out: of open requests, if nobody has looked at them since `before`, and of changed ones, also if they were still being sent
   * when the request changed. Marks them as looked at. Compare them after this transaction, and refresh each one that differs in one of its own.
   */
  lookAgain(before: Date, limit: number, now: Date): Promise<DeliveryRecord[]>;
  /**
   * The next message of a kind that is due, for one worker until `leaseUntil`. A new one whose last worker went away may have arrived: its
   * `errorCode` is `unclear` then, and `gave_up` when it was unclear before. More than one only for notices to the same person, up to
   * `notices`. The updates of a channel are `pace.updateMs` apart. Only the card of a person who pressed may go one
   * such step early, and the next of these cards not before that step has passed. All updates together keep the pace, and the others go on meanwhile.
   */
  claim(kind: PersonalChannelKind, owner: string, now: Date, leaseUntil: Date, options: { pace: ChannelAdapter["pace"]; notices: number }): Promise<DeliveryRecord[]>;
  /**
   * Once for each claim, after the calls for all copies of the card. A second call finds that the row is not held any more: it counts as a lost
   * lease and sends the card again, for ever if the loop does so each time.
   *
   * Fenced by the lease owner. `sent` goes back to waiting when the card changed meanwhile. What never was sent is given up when the channel was
   * turned off meanwhile. After a lost lease the message reference is kept and the card is sent once more, because nobody knows which of two
   * calls reached the platform last. Nothing else is written then, and nothing at all when the channel was forgotten.
   */
  settle(owner: string, delivery: DeliveryRecord, settlement: Settlement, now: Date): Promise<Settled>;
  byClickKey(channelId: string, clickKey: string): Promise<DeliveryRecord | undefined>;
  /** After a press: this card first, with the reason if it did not count, and a copy we did not know. A `refreshRequest` in the same transaction clears the reason, so it comes first. */
  answered(deliveryId: string, reply: ClickRefusal | null, copy: MessageRef | null, now: Date): Promise<void>;
  /** Who was written to about a request: every card, and for a person who has none on a channel one line for all notices about it. */
  told(organizationId: string, requestId: string): Promise<ToldRow[]>;
  /**
   * The new messages that the platform refused for a reason the adapter does not know, since it last took one and since somebody last saved the
   * settings: to how many people, and about how many things. One thing that is refused to everybody says something about its text, and nothing
   * about the channel.
   */
  refusedInARow(channelId: string): Promise<{ people: number; things: number }>;
  /** What was given up, newest first. */
  notSent(channelId: string, limit: number): Promise<NotSentRow[]>;
  deleteOld(before: Date, limit: number): Promise<number>;
}

/** One transaction. */
export interface ChannelPorts {
  channels: ChannelRepository; audit: AuditLog;
  /** `enqueueOnce`: false, and nothing is written, when a message with this ID is there already. */
  outbox: OutboxRepository & { enqueueOnce(message: OutboxMessageRecord): Promise<boolean> };
  /** Read now, with this person's access loaded now. Undefined when the approval is gone. */
  cardFacts(delivery: DeliveryRecord, now: Date): Promise<CardFacts | undefined>;
  /**
   * `stillUseful`: this person may read what it is about, and what it asks for is not done. `agent`, `approval` and `about` are null for a notice that
   * is about none, and for somebody who may not read it. `about` is the title of the approval, or else of the task, as somebody wrote it.
   */
  notice(delivery: DeliveryRecord): Promise<(NotificationRecord & { stillUseful: boolean; agent: { name: string; shareAction: ShareAction } | null; approval: { risk: DecisionRisk; expiresAt: Date } | null; about: string | null }) | undefined>;
  /** A member as they are now. Undefined when the membership or the user is off. */
  person(organizationId: string, membershipId: string, surface: Surface): Promise<PersonActor | undefined>;
  decisionByKey(organizationId: string, idempotencyKey: string): Promise<{ requestId: string; reviewerMembershipId: string; outcome: DecisionOutcome } | undefined>;
  /**
   * For `ToldView`: when the waiting `approval.unanswered` event of this version is due. Null if there is none, or it was processed. The
   * fan-out stores that event under `unansweredId`. The time means something only while the request is open and assigned to nobody.
   */
  everyoneElseAt(organizationId: string, requestId: string, revision: number): Promise<Date | null>;
  /** Queues an event for the fan-out. An approval event needs the task too. */
  notifyEvent(organizationId: string, event: NotificationEvent): Promise<void>;
}
export interface ChannelUnitOfWork { run<T>(work: (ports: ChannelPorts) => Promise<T>): Promise<T> }
