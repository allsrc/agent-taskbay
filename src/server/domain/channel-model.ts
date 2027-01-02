import type { NotificationKind } from "./notification-model";
import type { JsonValue } from "./persistence-model";

/** A way to reach people outside Taskbay. `webhook` reaches a program; the others reach one person each. */
export type ChannelKind = "webhook" | "slack" | "teams" | "email";
export type PersonalChannelKind = Exclude<ChannelKind, "webhook">;
/** `waiting`: the platform does not answer; nothing is sent, presses still count. `closing`: turned off, but cards that are out are still being updated. */
export type ChannelState = "off" | "checking" | "on" | "waiting" | "broken" | "closing";
/** The states in which a press counts. */
export const PRESSES_COUNT: ReadonlySet<ChannelState> = new Set(["on", "waiting"]);
export type NotifyChoice = "needs_me" | "all" | "off";
export type Json = Record<string, JsonValue>;
/** How presses come in: the platform calls an address of ours, or a worker holds an outbound connection. The setting is `receive` in a channel's config. */
export type Receives = "address" | "connection";
export const receivesBy = (config: Json): Receives => config.receive === "connection" ? "connection" : "address";
/** The names in `config` that Taskbay writes: found by `check`, or made here. Every other one was typed by an administrator. A save keeps them. */
export const FOUND_NAMES: Readonly<Record<ChannelKind, readonly string[]>> = { webhook: [], slack: ["teamId", "teamName", "appId", "botUserId", "extraScopes"], teams: ["teamsAppId"], email: [] };
/** "22:00", "07:00", "Europe/Berlin" */
export interface QuietHours { from: string; to: string; timeZone: string }
export interface Sealed { ciphertext: string; keyId: string }

/** Which kinds of channel the operator opened with `A2A_CHANNELS`. Mail servers are named there, so nobody can use the settings to probe the internal network. */
export interface ChannelsAllowed { webhook: boolean; slack: boolean; teams: boolean; emailHosts: readonly string[];
  /** Replaces the address of every platform in tests. A loopback address, or null. */
  testOrigin: string | null }
/** For a kind that has no settings yet. A stored channel is allowed only with its own settings: `channelAllowed`. */
export const kindAllowed = (allowed: ChannelsAllowed, kind: ChannelKind): boolean => kind === "email" ? allowed.emailHosts.length > 0 : allowed[kind];

/**
 * Everything that can be wrong with a channel, a link or a message, in one closed list of our own words: the type of `code`, `problem` and
 * `errorCode` everywhere. Each stands for one sentence that a person reads (`src/lib/channel-problems.ts`), so a new one is added here and
 * there, and there is no second one for the same thing. What a platform itself said is never stored or shown. The name or the number of its error
 * belongs in the log.
 */
export type ProblemCode =
  // About the whole channel.
  | "login_refused" // An adapter: the token, the app or the password is not accepted, or not any more.
  | "permission_missing" // An adapter: the login is fine, and the app lacks a right or a setting that Taskbay needs.
  | "posting_forbidden" // An adapter: the login is fine, and nobody may be written to, or not from this sender.
  | "no_secure_connection" // An adapter for mail: no TLS, or a certificate that cannot be trusted.
  | "other_workspace" // `check`: the login belongs to another workspace than the stored one.
  | "not_allowed" // `openChannel`: the operator does not allow these settings any more.
  | "secret_unreadable" // `openChannel`: the vault key is missing, or the secret belongs to another row.
  | "no_answer" // An adapter: the platform was asked and gave no answer, or only said that it has a fault. For a channel: it has been so for minutes.
  | "not_connected" // An adapter: the platform was not reached, or the connection broke. Nothing was sent.
  | "stopped" // An adapter: `listen` ended because it was told to.
  | "messages_refused" // The delivery loop: the platform refused messages to several people in a row, for a reason that the adapter does not know.
  // About a person.
  | "nobody_found" // `locate`: nobody there has what was typed.
  | "not_a_member" // `locate`: a guest, a bot, or somebody from another company.
  | "wrong_domain" // `locate` for mail: no address, or none in a domain that is allowed.
  | "person_gone" // An adapter: the account cannot be reached there, or not any more. Also the delivery loop, when a conversation is gone for the third time.
  | "not_installed" // An adapter for Teams: this person does not have the app, removed it or blocked it.
  | "address_refused" // An adapter for mail: the server does not take mail for this address.
  | "too_many_codes" // `sendCode`: this account got as many link codes as it may in an hour, whoever asked for them.
  // About one message.
  | "message_refused" // An adapter: the platform does not take this message.
  | "message_gone" // An adapter: the message that should change is not there any more, alone or with its conversation, or cannot be changed.
  | "too_large" // An adapter: the message is larger than the platform takes.
  | "unclear" // The delivery loop: nobody knows whether it arrived. After the second time it is given up.
  | "gave_up" // The delivery loop: its time was over before it could be sent.
  | "internal" // The delivery loop: a fault of our own. The log says which.
  | "quiet_hours" // The fan-out: it waits for the end of the person's quiet hours.
  | "many_cards"; // The fan-out: it waits, because the agent sent this person as many cards as it may in an hour.

/**
 * How much of an agent's approvals may be shown outside Taskbay, and with it whether they can be decided there. `never`: only that there is
 * one, and no person's name. `stated`: titles, and the exact action with buttons when the agent says that the risk is low or medium. `unstated`:
 * also when it says nothing.
 */
export type ShareAction = "never" | "stated" | "unstated";
export const SHARE_ACTIONS: readonly ShareAction[] = ["never", "stated", "unstated"];
/** Titles, other text a person or an agent wrote, and the names of the people who had a part in it may leave Taskbay. */
export const sharesText = (share: ShareAction): boolean => share !== "never";

/** Where one person is written to, and where one message lies. A press is only accepted from a conversation we already know. */
export interface Address extends Json { conversation: string }
export interface MessageRef extends Json { conversation: string; message: string }

export interface ChannelRecord { id: string; organizationId: string; kind: ChannelKind; state: ChannelState;
  /** Shown to administrators, so never a secret. */
  config: Json; secret: Sealed | null;
  /** Kept until a message succeeds or the settings are saved, so one fault is announced once. */
  problem: ProblemCode | null;
  /** The last request that the platform provably sent. Without one, cards have no buttons. */
  heardAt: Date | null; checkedAt: Date | null; checkAt: Date | null;
  /** Rounds in a row without an answer. */
  failures: number;
  /** Only while a worker holds an outbound connection: since when it is up, and how long that is known. */
  listeningSince: Date | null; listenerUntil: Date | null;
  /** When the present state began. The database keeps it: `save` reads only the state. */
  stateSince: Date; createdAt: Date;
  /** When a person last changed the settings, or turned the channel on or off. */
  updatedAt: Date;
  /** Rises with every change of the settings; what a worker notes leaves it alone. 0: not stored yet. */
  version: number }

/** One link for its whole life. Linking another account ends this row and starts a new one, so an old card can never reach a new account. */
export interface AccountRecord { id: string; organizationId: string; channelId: string; membershipId: string; state: "pending" | "linked" | "ended";
  /** Set only while linked: proven, and unique per channel. */
  externalId: string | null; label: string | null; address: Address | null; notify: NotifyChoice; problem: ProblemCode | null;
  /** While pending: what was typed and who was found. It proves nothing. */
  pending: { typed: string; externalId?: string } | null; codeSentAt: Date | null; codeAttempts: number; createdAt: Date; updatedAt: Date }

export type DeliveryKind = "card" | "notice" | "code";
export type DeliveryStatus = "pending" | "sending" | "sent" | "failed" | "skipped";
/** Why a message waits although nothing is wrong. Stored as its `errorCode` until it is sent. */
export type WaitReason = Extract<ProblemCode, "quiet_hours" | "many_cards">;
/** One message to one person on one channel. The row says what should be shown; a worker closes the gap. */
export interface DeliveryRecord { id: string; organizationId: string; channelId: string; accountId: string; kind: DeliveryKind; notificationId: string | null; requestId: string | null; revision: number | null;
  /** Exists only on this person's card. Never logged, never returned by an API. */
  clickKey: string; status: DeliveryStatus;
  /** The smaller goes first. 0: the card of the person who pressed. 1: new. 2: another change. 3: a closed approval, only because the link ended. */
  priority: number;
  /** `wanted` rises with every change, and is 0 once the channel was forgotten; `shown` is the digest of what the last successful call showed. */
  wanted: number; shown: string | null;
  /** Every known copy on the platform. Empty: nothing was sent yet. */
  messages: MessageRef[]; reply: string | null; availableAt: Date; giveUpAt: Date; attempts: number;
  errorCode: ProblemCode | null; sentAt: Date | null; createdAt: Date; updatedAt: Date }

export const CLICK_MAX_AGE_MS = 5 * 60_000;
export const CHAT_SIGN_IN_MAX_AGE_MS = 14 * 24 * 3_600_000;
export { MAX_CARDS_PER_HOUR, MAX_OUTSIDE } from "../../shared/channel-types";

const NEEDS_ME: ReadonlySet<NotificationKind> = new Set(["approval.requested", "approval.revised", "approval.assigned", "approval.unanswered", "approval.expiring", "approval.not_sent", "approval.not_received",
  "task.assigned", "task.escalated", "task.needs_input", "channel.linked", "channel.broken", "test"]);
/** These stay in the app, whatever a person chose. */
export const APP_ONLY: ReadonlySet<NotificationKind> = new Set(["approval.recorded", "channel.unreachable"]);
export const wants = (choice: NotifyChoice, kind: NotificationKind) => !APP_ONLY.has(kind) && (choice === "all" || (choice === "needs_me" && NEEDS_ME.has(kind)));

/** When a person last signed in to Taskbay; null if never. "development": this installation has development sign-in, which keeps no sessions. */
export type LastSignIn = Date | null | "development";
/** Whether somebody has to open Taskbay before they may decide in a chat. Whoever was blocked at the sign-in provider keeps the chat account for longer. */
export const signInTooOld = (last: LastSignIn, now: Date): boolean => last !== "development" && (last === null || now.getTime() - last.getTime() > CHAT_SIGN_IN_MAX_AGE_MS);
export const SIGN_IN_TEXT = "You have not signed in to Agent Taskbay for two weeks. Open it to decide this.";
/** On the card of somebody who could decide if the request were not assigned. They have nothing to do, so a card that would say it is not sent as a new message. */
export const ASSIGNED_TEXT = "This is assigned to someone else.";

const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
/** When a message due at `at` may be sent: `at` itself, or the end of the person's quiet hours. A time zone this process does not know means no quiet hours. */
export function afterQuietHours(quiet: QuietHours | null, at: Date): Date {
  if (!quiet || quiet.from === quiet.to) return at;
  let local: Intl.DateTimeFormat;
  try { local = new Intl.DateTimeFormat("en-GB", { timeZone: quiet.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); } catch { return at; }
  const from = minutes(quiet.from), to = minutes(quiet.to);
  const quietAt = (time: Date) => { const now = minutes(local.format(time)); return from < to ? now >= from && now < to : now >= from || now < to; };
  // Steps of a minute on the real clock, so a change to or from summer time needs no special case.
  let time = at;
  for (let step = 0; step < 24 * 60 && quietAt(time); step++) time = new Date(Math.floor(time.getTime() / 60_000) * 60_000 + 60_000);
  return time;
}
