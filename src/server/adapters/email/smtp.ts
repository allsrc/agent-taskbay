import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Failed, OpenChannel } from "../../application/ports/channels";

/** What an administrator typed (`channel-config.ts`). */
export interface EmailConfig { host: string; port: 465 | 587; user: string | null; from: string; fromName: string; domains: string[] }
export const configOf = (channel: OpenChannel) => channel.config as unknown as EmailConfig;
/** The whole domain, never a part of it: after the last @. */
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/**
 * How one call reaches the mail server. Always over TLS with a certificate that is checked, and with the login whenever there is one: a server
 * that offers neither gets nothing. Nobody can turn that off. `testOrigin` stands in for every mail server, which still has to prove its own name.
 */
export function smtpOptions(channel: OpenChannel, testOrigin: string | null): SMTPTransport.Options {
  const { host, port, user, from } = configOf(channel), standIn = testOrigin === null ? null : new URL(testOrigin);
  return {
    ...(standIn ? { host: standIn.hostname.replace(/^\[|\]$/g, ""), port: Number(standIn.port), servername: host } : { host, port }),
    // The name we greet with. The default would tell the name of this computer.
    name: domainOf(from), secure: port === 465, requireTLS: true, tls: { minVersion: "TLSv1.2" },
    // Shorter than the time a worker has for one message, and the last one longer than the others, or a missing greeting looks like a lost answer.
    dnsTimeout: 10_000, greetingTimeout: 15_000, connectionTimeout: 30_000, socketTimeout: 120_000,
    disableFileAccess: true, disableUrlAccess: true, maxRecipients: 1,
    ...(user ? { forceAuth: true, auth: { user, pass: channel.secret.password as string | undefined } } : {}),
  };
}

export interface Mail { id: string; from: { name: string; address: string }; to: string; subject: string; text: string; html: string }
/** One mail to one person, over a connection of its own. Addresses are objects everywhere, because a text is read as a list of several. */
export async function send(options: SMTPTransport.Options, { id, from, to, ...content }: Mail, signal: AbortSignal): Promise<void> {
  const only = (address: string) => ({ name: "", address });
  await nodemailer.createTransport(options).sendMail({ ...content, signal, from, to: [only(to)], envelope: { from: only(from.address), to: [only(to)] },
    // The same for a repeat, so that a mail program may show only one of the two.
    messageId: `<${id}@${domainOf(from.address)}>`,
    // Out-of-office notes are not wanted. "All" would also keep back the mail that says that an address does not exist.
    headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "OOF, AutoReply" } });
}

/** Connects, starts TLS and logs in, and sends nothing. The library's own `verify` cannot be stopped. */
export function login(options: SMTPTransport.Options, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = new SMTPConnection(options), stopped = (code: string) => Object.assign(new Error("No answer."), { code });
    // The first answer counts: closing the connection calls this once more.
    const end = (error?: Error | null) => { signal.removeEventListener("abort", stop); if (error) { reject(error); connection.close(); } else { resolve(); connection.quit(); } };
    const stop = () => end(stopped("EABORT"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    connection.on("error", end); connection.once("end", () => end(stopped("ECONNECTION")));
    connection.connect((error) => error || !options.auth ? end(error) : connection.login({ user: options.auth.user, pass: options.auth.pass }, end));
  });
}

// ---- what went wrong

interface SmtpError { name: string; code?: string; command?: string; originalCode?: string; timeoutType?: string; responseCode?: number; response?: string }
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** As in "550 5.1.1". Microsoft also writes "550.5.2.241". */
const STATUS = /^\d{3}[ .-](\d\.\d{1,3}\.\d{1,3})\b/;
const CERTIFICATE = /CERT|^ERR_TLS|^ERR_SSL|UNABLE_TO_/;
const NOT_CONNECTED = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);
const BEFORE_ANYTHING = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);
const BAD_ADDRESS = /^5\.1\.(1|2|3|6|10)$/;
/** Too much for today: 5.1.90 and the texts are Exchange and Google, 5.4.5 is Google. */
const QUOTA = /^5\.1\.90$|^5\.4\.5$/, QUOTA_TEXT = /Submission ?Quota ?Exceeded|SMTP relay sending limit exceeded/i;
/** Too many at once at Exchange, and too many to a few people in High Volume Email. */
const BUSY = /^4\.(3\.2|4\.244)$/;
/** Too fast for Google, which asks for a pause of ten minutes. */
const TOO_FAST = /^4\.7\.28$/, TOO_FAST_TEXT = /Peak SMTP relay limit exceeded/i;
/**
 * Refusals that the next mail would get too. 5.7.57 not signed in, 5.7.60 not allowed to send as this sender, 5.1.8 sender blocked, 5.7.240 and
 * 5.2.240 to 241 High Volume Email is not set up, 5.2.251 to 255 Exchange holds the mailbox back after many errors. For a full mailbox of the
 * sender and for a relay that does not know us only the text tells it: Google, Postfix, Exchange and sendmail, in this order.
 */
const SENDER = /^5\.7\.(57|60|240)$|^5\.2\.(24[01]|25[1-5])$|^5\.1\.8$/, SENDER_TEXT = /STOREDRV\.Submission|Invalid credentials for relay|Email relay denied|Relay access denied|Unable to relay|Relaying denied/i;

/** The numbers of an error, for the log. Never its text: a mail server repeats the address in it. */
export function errorNumbers(error: unknown): string {
  const { code, name, command, originalCode, timeoutType, responseCode, response = "" } = error as SmtpError;
  return [code ?? name, command, originalCode, timeoutType, responseCode, STATUS.exec(response)?.[1]].filter(Boolean).join(" ");
}

/**
 * What a failed call means. Only an error that came before the content, and a refusal, say for certain that nothing arrived. `checkShows` is true
 * only where `login` fails as well. What is neither the server nor the way to it is a fault of our own, and thrown again: a refusal would be final.
 */
export function failureOf(error: unknown): Failed {
  const { code, command, originalCode = "", timeoutType = "", responseCode: reply = 0, response = "" } = error as SmtpError, status = STATUS.exec(response)?.[1] ?? "";
  const broken = (problem: "login_refused" | "no_secure_connection" | "posting_forbidden", checkShows: boolean): Failed => ({ kind: "broken", code: problem, checkShows });
  const retry = (problem: "no_answer" | "not_connected", mayHaveArrived: boolean): Failed => ({ kind: "retry", code: problem, mayHaveArrived });
  const addressRefused: Failed = { kind: "unreachable", code: "address_refused" }, messageRefused: Failed = { kind: "refused", code: "message_refused" };

  if (code === "ETLS" || (code === "ESOCKET" && CERTIFICATE.test(originalCode))) return broken("no_secure_connection", true);
  if (QUOTA.test(status) || QUOTA_TEXT.test(response)) return { kind: "later", afterMs: HOUR };
  if (TOO_FAST.test(status) || TOO_FAST_TEXT.test(response)) return { kind: "later", afterMs: 10 * MINUTE };
  if (BUSY.test(status)) return { kind: "later", afterMs: MINUTE };
  // Not now, and not taken.
  if (reply >= 400 && reply < 500) return retry("no_answer", false);
  switch (code) {
    case "EAUTH": return broken("login_refused", true);
    case "EDNS": return retry("not_connected", false);
    case "ESOCKET": return NOT_CONNECTED.has(originalCode) ? retry("not_connected", false) : retry("no_answer", true);
    case "ETIMEDOUT": return BEFORE_ANYTHING.has(timeoutType) ? retry("not_connected", false) : retry("no_answer", true);
    // With a reply it refused us at the door, as for a blocked address of this network.
    case "ECONNECTION": case "EPROTOCOL": return reply >= 500 ? broken("posting_forbidden", true) : retry("no_answer", true);
    case "EABORT": return retry("no_answer", true);
    case "EENVELOPE":
      if (command === "API") return addressRefused;
      if (command === "MAIL FROM" || SENDER.test(status) || SENDER_TEXT.test(response)) return broken("posting_forbidden", false);
      return BAD_ADDRESS.test(status) || reply === 556 ? addressRefused : messageRefused;
    case "EMESSAGE": return SENDER.test(status) || SENDER_TEXT.test(response) ? broken("posting_forbidden", false) : messageRefused;
    default: throw error;
  }
}
