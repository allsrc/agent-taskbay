/**
 * Browser-facing shapes of the channels: Slack, Teams, email and the webhook. Never a secret, and never the key of a card. The small names
 * repeat `server/domain/channel-model.ts`, which also says who uses each `ProblemCode`, and when.
 */
export type ChannelKind = "webhook" | "slack" | "teams" | "email";
/** The webhook reaches a program; the others reach one person each. */
export type PersonalChannelKind = Exclude<ChannelKind, "webhook">;
/** `waiting`: the platform does not answer. `broken`: only a repair helps. `closing`: turned off, and cards that are out are still being updated. */
export type ChannelState = "off" | "checking" | "on" | "waiting" | "broken" | "closing";
export type NotifyChoice = "needs_me" | "all" | "off";
/** When the titles and exact actions of an agent's approvals are shown in Slack and Teams, with buttons: never, when the agent says that the risk is low or medium, or also when it does not say. */
export type ShareAction = "never" | "stated" | "unstated";
/** "22:00", "07:00", "Europe/Berlin" */
export interface QuietHours { from: string; to: string; timeZone: string }
/** Why a channel, a link or a message does not work, or why a message waits. `src/lib/channel-problems.ts` has the sentence for each. */
export type ProblemCode = "login_refused" | "permission_missing" | "posting_forbidden" | "no_secure_connection" | "other_workspace" | "not_allowed" | "secret_unreadable" | "no_answer" | "not_connected" | "stopped" | "messages_refused"
  | "nobody_found" | "not_a_member" | "wrong_domain" | "person_gone" | "not_installed" | "address_refused" | "too_many_codes"
  | "message_refused" | "message_gone" | "too_large" | "unclear" | "gave_up" | "internal" | "quiet_hours" | "many_cards";
/** An event is sent outside Taskbay to at most so many people. With more, only their team is, or nobody. */
export const MAX_OUTSIDE = 25;
/** So many cards of one agent reach one person in an hour. The next ones wait. */
export const MAX_CARDS_PER_HOUR = 20;

// ---- administrators

export interface ChannelSettingsView {
  kind: ChannelKind;
  /** Null until it is saved once. It is part of the address that Slack and Azure call. */
  id: string | null;
  /** The operator named this kind in `A2A_CHANNELS`, and still allows the stored settings, such as the mail server. */
  allowed: boolean;
  state: ChannelState | "not_set_up";
  /** `environment`: the operator set it with variables, which win, and the page only shows it. */
  source: "database" | "environment";
  /** What an administrator typed, and what the check found. `publicOrigin` is there only if somebody typed one. */
  config: Record<string, unknown>;
  /** The complete address that Slack or Azure calls. Null while there is no `id`, and where nobody calls: email, the webhook, and a channel that receives over an outbound connection. */
  receivesAt: string | null;
  /** Every secret that these settings need is stored. */
  hasSecret: boolean;
  problem: ProblemCode | null;
  /** When the settings were saved last, and since when `state` holds. Null until they are saved once. */
  savedAt: string | null; stateSince: string | null;
  /** The last request that the platform provably sent. Without one, cards have no buttons. */
  heardAt: string | null; checkedAt: string | null;
  /** For a channel that receives over an outbound connection: since when it is up, null while it is down. Null for one that receives at an address. */
  connection: { since: string | null } | null;
  linked: number; waiting: number; notSent: number;
  /** Cards on the platform that belong to an open approval. */
  openCards: number;
  /** Sent back with a change, so nobody overwrites what somebody else saved. Null until it is saved once. */
  version: number | null;
  /** The mail servers that the operator allowed. Empty for the other kinds. */
  emailHosts: string[];
}
export interface ChannelsPageView {
  /** One of each kind, also of those that the operator does not allow. */
  channels: ChannelSettingsView[]; anyAllowed: boolean;
  /** Kinds with work that no worker has picked up for a minute: none is running, or `A2A_CHANNELS` is not set for it. */
  unattended: ChannelKind[];
  /** Agents whose approvals are announced in Taskbay only, because more than `MAX_OUTSIDE` people, or as many in the agent's team, would get each message. */
  largeAudiences: Array<{ agentId: string; name: string; people: number }>;
}
export interface NotSentView { id: string; person: string; what: string; errorCode: ProblemCode | null; at: string }

// ---- one's own

export interface MyChannelView {
  kind: PersonalChannelKind;
  /** The link, and one that waits for its code. Both are there while somebody links another account. */
  accountId: string | null; pendingId: string | null;
  state: "not_linked" | "finding" | "code_sent" | "confirm" | "linked" | "problem" | "locked";
  label: string | null; pendingLabel: string | null; problem: ProblemCode | null; notify: NotifyChoice;
  how: "code_from_us" | "code_to_bot" | "connect";
  /** What an address has to end in. Empty where no address is typed. */
  domains: string[];
  /** False while the channel is off, checked or broken, or its platform does not answer: then nothing is sent, and nobody can link. */
  working: boolean;
}
export interface MyNotificationSettingsView {
  /** The operator opened a way to reach people outside Taskbay. Without one there is nothing to choose. */
  anyAllowed: boolean;
  channels: MyChannelView[]; quietHours: QuietHours | null;
}

// ---- an approval, and the agent page

export interface ToldView {
  /**
   * `version` is null for a notice, as by email. `sentAt`: when it first went out, null if it never did. `dueAt`: when it, or a change of what is
   * out, is sent next. `errorCode` also says why a message waits.
   */
  sent: Array<{ name: string; channel: PersonalChannelKind; version: number | null; state: "waiting" | "sent" | "not_needed" | "not_sent"; sentAt: string | null; dueAt: string | null; errorCode: ProblemCode | null }>;
  /** When everyone else who may review is told (`ChannelPorts.everyoneElseAt`). Null when nobody is left, it happened, or the request is decided or assigned. */
  everyoneElseAt: string | null;
}
/** Who would be told now about a new approval of this agent. */
export interface ApprovalAudienceView {
  why: "team" | "everyone" | "nobody";
  /** The people who are told at once, `total` of them, and how many of these are reached outside Taskbay. */
  people: Array<{ name: string; channels: PersonalChannelKind[] }>; total: number; outside: number;
  /** How many more may review, and hear of it only later. Together with `total` more than `MAX_OUTSIDE`: in Taskbay only. 0 when nobody is left. */
  others: number;
}
