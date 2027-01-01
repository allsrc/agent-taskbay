/**
 * Browser-facing shapes of the channels: Slack, Teams, email and the webhook. Never a secret, and never the key of a card. `problem` and
 * `errorCode` are our own short codes; the browser has a sentence for each. The small names repeat `server/domain/channel-model.ts`.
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
  problem: string | null;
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
  channels: ChannelSettingsView[]; anyAllowed: boolean;
  /** Agents without a team that more people can review than are messaged. */
  largeAudiences: Array<{ agentId: string; name: string; people: number }>;
}
export interface NotSentView { id: string; person: string; what: string; errorCode: string | null; at: string }

// ---- one's own

export interface MyChannelView {
  kind: PersonalChannelKind;
  /** The link, and one that waits for its code. Both are there while somebody links another account. */
  accountId: string | null; pendingId: string | null;
  state: "not_linked" | "finding" | "code_sent" | "confirm" | "linked" | "problem" | "locked";
  label: string | null; pendingLabel: string | null; problem: string | null; notify: NotifyChoice;
  how: "code_from_us" | "code_to_bot" | "connect";
}
export interface MyNotificationSettingsView { channels: MyChannelView[]; quietHours: QuietHours | null }

// ---- an approval, and the agent page

export interface ToldView {
  /**
   * `version` is null for a notice, as by email. `sentAt`: when it first went out, null if it never did. `dueAt`: when it, or a change of what is
   * out, is sent next. `errorCode` also says why a message waits.
   */
  sent: Array<{ name: string; channel: PersonalChannelKind; version: number | null; state: "waiting" | "sent" | "not_needed" | "not_sent"; sentAt: string | null; dueAt: string | null; errorCode: string | null }>;
  /** When everyone else who may review is told (`ChannelPorts.everyoneElseAt`). Null when nobody is left, it happened, or the request is decided or assigned. */
  everyoneElseAt: string | null;
}
/** Who would be told now about a new approval of this agent. */
export interface ApprovalAudienceView {
  why: "team" | "everyone" | "nobody";
  people: Array<{ name: string; channels: PersonalChannelKind[] }>; total: number; outside: number;
}
