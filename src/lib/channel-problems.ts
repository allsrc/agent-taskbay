import { MAX_CARDS_PER_HOUR, type ChannelKind, type ProblemCode } from "@/shared/channel-types";

/** Where the sentence is read. */
export interface ProblemReader {
  kind: ChannelKind;
  /** On one's own settings page, where it is about the reader's own link: one that works, or one that still waits for its code. */
  own?: "linked" | "pending";
  /** For `wrong_domain`: what an address has to end in. */
  domains?: readonly string[];
}
type Words = ProblemReader & { domains: readonly string[]; name: string };
const NAME: Record<ChannelKind, string> = { slack: "Slack", teams: "Teams", email: "The mail server", webhook: "The receiver" };

/**
 * What a person reads for each code, as whole sentences. The last two say why a message waits, and stand in brackets after the time:
 * "waiting until 07:00 (quiet hours)". A code that is not here does not compile.
 */
const SENTENCE: Record<ProblemCode, string | ((words: Words) => string)> = {
  login_refused: ({ kind, name }) => `${name} no longer accepts the ${kind === "slack" ? "token" : kind === "teams" ? "client secret" : "login"}.`,
  permission_missing: ({ name }) => `The app in ${name} lacks a permission or a setting that Taskbay needs.`,
  posting_forbidden: ({ kind, name }) => kind === "email" ? "The mail server takes no mail from this sender." : `${name} does not let the app write to people.`,
  no_secure_connection: "The mail server offers no secure connection, or its certificate cannot be trusted.",
  other_workspace: "This token belongs to another workspace. Turn the channel off and forget it to move there.",
  not_allowed: "No longer allowed on this installation.",
  secret_unreadable: "The stored secret cannot be opened. Type it again, or ask the operator for the vault key.",
  no_answer: ({ name }) => `${name} does not answer.`,
  not_connected: ({ name }) => `${name} cannot be reached.`,
  stopped: "The worker that held the connection was stopped.",
  messages_refused: ({ name }) => `${name} refused messages to several people in a row. The log of the worker names the error.`,

  nobody_found: ({ kind, name }) => kind === "slack" ? "Nobody in this Slack workspace uses that address. Try your member ID (Slack, Profile, Copy member ID)." : `${name} does not know this account.`,
  not_a_member: ({ kind }) => `Only ${kind === "slack" ? "members of this workspace" : "people of this organization"} can link.`,
  wrong_domain: ({ domains }) => domains.length ? `Addresses must end in ${domains.length > 1 ? `${domains.slice(0, -1).join(", ")} or ` : ""}${domains.at(-1)}.` : "This address is not in a domain that is allowed.",
  // While a link waits for its code there is no next message and no test, so all one can do is to start it again.
  person_gone: ({ name, own }) => own === "linked" ? `${name} could not deliver the last message. The next one tries again.` : `${name} cannot reach this account.${own ? " Check the address or the name and start again." : ""}`,
  not_installed: ({ own }) => `The app is not installed for ${own ? "you" : "this person"} in Teams yet.`,
  address_refused: ({ own }) => `The mail server refused this address.${own === "linked" ? " Choose “Send me a test” to try again." : own ? " Check it and start again." : ""}`,
  too_many_codes: "Too many codes were sent to this account. Try again in an hour.",

  message_refused: ({ name }) => `${name} refused this message.`,
  message_gone: "The message is not there any more, or cannot be changed.",
  too_large: ({ name }) => `The message is too large for ${name === NAME.email ? "the mail server" : name}.`,
  unclear: ({ name }) => `${name} did not say whether the message arrived.`,
  gave_up: "It could not be sent in time.",
  internal: "Something went wrong in Taskbay. The log of the worker says what.",
  quiet_hours: "quiet hours",
  many_cards: `this agent sent ${MAX_CARDS_PER_HOUR} in an hour`,
};

export function problemText(code: ProblemCode, { kind, own, domains = [] }: ProblemReader): string {
  const sentence = SENTENCE[code];
  return typeof sentence === "string" ? sentence : sentence({ kind, own, domains, name: NAME[kind] });
}
