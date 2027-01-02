import type { Readable } from "node:stream";
import nodemailer from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type { Failed, OpenChannel } from "../../application/ports/channels";

/** What an administrator typed (`channel-config.ts`). */
export interface EmailConfig { host: string; port: 465 | 587; user: string | null; from: string; fromName: string; domains: string[] }
export const configOf = (channel: OpenChannel) => channel.config as unknown as EmailConfig;
/** The whole domain, never a part of it: after the last @. */
export const domainOf = (address: string) => address.slice(address.lastIndexOf("@") + 1);

/**
 * How one call reaches the mail server. Always over TLS with a certificate that is checked, and with the login whenever there is one: a server
 * that offers neither gets nothing. Nobody can turn that off, NODE_TLS_REJECT_UNAUTHORIZED included. `testOrigin` stands in for every mail
 * server, which still has to prove its own name.
 */
export function smtpOptions(channel: OpenChannel, testOrigin: string | null): Options {
  const { host, port, user, from } = configOf(channel), standIn = testOrigin === null ? null : new URL(testOrigin);
  return {
    ...(standIn ? { host: standIn.hostname.replace(/^\[|\]$/g, ""), port: Number(standIn.port), servername: host } : { host, port }),
    // The name we greet with. The default would tell the name of this computer.
    name: domainOf(from), secure: port === 465, requireTLS: true, tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    // Shorter than the time a worker has for one message.
    dnsTimeout: 10_000, greetingTimeout: 15_000, connectionTimeout: 30_000, socketTimeout: 120_000,
    ...(user ? { auth: { user, pass: channel.secret.password as string | undefined } } : {}),
  };
}
type Options = SMTPConnection.Options & { auth?: { user: string; pass: string | undefined } };

export interface Mail { id: string; from: { name: string; address: string }; to: string; subject: string; text: string; html: string }
/** One mail to one person, over a connection of its own. Addresses are objects everywhere, because a text is read as a list of several. */
export async function send(options: Options, { id, from, to, ...content }: Mail, signal: AbortSignal): Promise<void> {
  const only = (address: string) => ({ name: "", address }), writer = nodemailer.createTransport({ streamTransport: true, disableFileAccess: true, disableUrlAccess: true, maxRecipients: 1 });
  const { envelope, message } = await writer.sendMail({ ...content, from, to: [only(to)], envelope: { from: only(from.address), to: [only(to)] },
    // The same for a repeat, so that a mail program may show only one of the two.
    messageId: `<${id}@${domainOf(from.address)}>`,
    // Out-of-office notes are not wanted. "All" would also keep back the mail that says that an address does not exist.
    headers: { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "OOF, AutoReply" } });
  await session(options, signal, { envelope, content: message as Readable });
}
/** Connects, starts TLS and logs in, and sends nothing. */
export const login = (options: Options, signal: AbortSignal): Promise<void> => session(options, signal);

/**
 * From the connection to the goodbye, with a mail or without. The library can do both by itself, but then a check cannot be stopped, and nobody
 * learns whether a session that broke had come to the content. Only from there on a mail may have arrived, and the error says so as `begun`.
 */
function session(options: Options, signal: AbortSignal, mail?: { envelope: SMTPConnection.Envelope; content: Readable }): Promise<void> {
  return new Promise((resolve, reject) => {
    const connection = new SMTPConnection(options), stopped = (code: string) => Object.assign(new Error("No answer."), { code });
    // The first answer counts: closing the connection calls this once more.
    const end = (error?: Error | null) => {
      signal.removeEventListener("abort", stop);
      if (error) reject(Object.assign(error, { begun: mail?.content.readableDidRead })); else { resolve(); connection.quit(); }
      // Nobody waits for the answer to the goodbye: a server that gives none would keep a worker from ending.
      connection.close();
    };
    const stop = () => end(stopped("EABORT"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    const deliver = (error?: Error | null) => error || !mail ? end(error) : connection.send(mail.envelope, mail.content, end);
    connection.on("error", end); connection.once("end", () => end(stopped("ECONNECTION")));
    connection.connect((error) => error || !options.auth ? deliver(error) : connection.login(options.auth, deliver));
  });
}

// ---- what went wrong

interface SmtpError { name: string; begun?: boolean; code?: string; syscall?: string; command?: string; originalCode?: string; timeoutType?: string; responseCode?: number; response?: string }
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** As in "550 5.1.1". Microsoft also writes "550.5.2.241". */
const STATUS = /^\d{3}[ .-](\d\.\d{1,3}\.\d{1,3})\b/;
const CERTIFICATE = /CERT|^ERR_TLS|^ERR_SSL|UNABLE_TO_/;
const BEFORE_ANYTHING = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);
const BAD_ADDRESS = /^5\.1\.(1|2|3|6|10)$/;
/** Too much for today: 5.1.90 is Exchange, 5.4.5 Google, and the texts are Exchange, Google and Amazon SES. */
const QUOTA = /^5\.1\.90$|^5\.4\.5$/, QUOTA_TEXT = /Submission ?Quota ?Exceeded|SMTP relay sending limit exceeded|Daily message quota exceeded/i;
/** Too many at once at Exchange, and too many to a few people in High Volume Email. */
const BUSY = /^4\.(3\.2|4\.244)$/;
/** Too fast for Google, which asks for a pause of ten minutes. */
const TOO_FAST = /^4\.7\.28$/, TOO_FAST_TEXT = /Peak SMTP relay limit exceeded/i;
/**
 * Refusals that the next mail would get too: the channel has to stop, or every notice is thrown away for itself. 5.7.57 not signed in, 5.7.30 takes no
 * passwords any more, 5.7.60 not allowed to send as this sender, 5.1.8 sender blocked, 5.7.240 and 5.2.240 to 241 High Volume Email is not set up,
 * 5.2.251 to 255 Exchange holds the mailbox back after many errors. Often only the text tells it: a full mailbox of the sender at Exchange, a network
 * that is unknown or blocked at Google, Exchange, sendmail, Exim and Postfix, then the sender at Postfix, and the sender, login or account at Amazon
 * SES. Most servers say so only after RCPT TO.
 */
const SENDER = /^5\.7\.(30|57|60|240)$|^5\.2\.(24[01]|25[1-5])$|^5\.1\.8$/;
const SENDER_TEXT = /STOREDRV\.Submission|Invalid credentials for relay|Email relay denied|Unable to relay|Relaying denied|relay not permitted|not permitted to relay|Client host|Sender address rejected|Helo command rejected|Email address is not verified|not authorized to perform|Sending paused/i;
/** Postfix says it with a 4xx code too, though trying again does not help. */
const NO_RELAY = /Relay access denied/i;

/** The numbers of an error, for the log. Never its text: a mail server repeats the address in it. */
export function errorNumbers(error: unknown): string {
  const { code, name, command, originalCode, timeoutType, responseCode, response = "" } = error as SmtpError;
  return [code ?? name, command, originalCode, timeoutType, responseCode, STATUS.exec(response)?.[1]].filter(Boolean).join(" ");
}

/**
 * What a failed call means. Nothing arrived if the session broke before the content, or if the server refused. `checkShows` is true only where
 * `login` fails as well. What is neither the server nor the way to it is a fault of our own, and thrown again: a refusal would be final.
 */
export function failureOf(error: unknown): Failed {
  const { begun = false, code, syscall, command, originalCode = "", timeoutType = "", responseCode: reply = 0, response = "" } = error as SmtpError, status = STATUS.exec(response)?.[1] ?? "";
  // Without the addresses, because anybody can type one that reads like a sentence of the server.
  const said = response.split(/\s+/).filter((word) => !word.includes("@")).join(" ");
  const broken = (problem: "login_refused" | "no_secure_connection" | "posting_forbidden", checkShows: boolean): Failed => ({ kind: "broken", code: problem, checkShows });
  const retry = (problem: "no_answer" | "not_connected"): Failed => ({ kind: "retry", code: problem, mayHaveArrived: begun && !reply });
  const addressRefused: Failed = { kind: "unreachable", code: "address_refused" }, messageRefused: Failed = { kind: "refused", code: "message_refused" };

  if (QUOTA.test(status) || QUOTA_TEXT.test(said)) return { kind: "later", afterMs: HOUR };
  if (TOO_FAST.test(status) || TOO_FAST_TEXT.test(said)) return { kind: "later", afterMs: 10 * MINUTE };
  if (BUSY.test(status)) return { kind: "later", afterMs: MINUTE };
  if (NO_RELAY.test(said)) return broken("posting_forbidden", false);
  // Not now, and not taken. Also where it has no TLS for the moment.
  if (reply >= 400 && reply < 500) return retry("no_answer");
  if (code === "ETLS" || (code === "ESOCKET" && CERTIFICATE.test(originalCode))) return broken("no_secure_connection", true);
  // 530: it wants a login.
  const senderRefused = command === "MAIL FROM" || reply === 530 || SENDER.test(status) || SENDER_TEXT.test(said);
  switch (code) {
    case "EAUTH": return broken("login_refused", true);
    case "EDNS": return retry("not_connected");
    // Node puts the errors of several addresses into one.
    case "ESOCKET": return retry(syscall === "connect" || error instanceof AggregateError ? "not_connected" : "no_answer");
    case "ETIMEDOUT": return retry(BEFORE_ANYTHING.has(timeoutType) ? "not_connected" : "no_answer");
    // With a reply it refused us at the door, as for a blocked address of this network.
    case "ECONNECTION": case "EPROTOCOL": return reply >= 500 ? broken("posting_forbidden", true) : retry("no_answer");
    case "EABORT": return retry("no_answer");
    case "EENVELOPE":
      if (command === "API") return addressRefused;
      if (senderRefused) return broken("posting_forbidden", false);
      return BAD_ADDRESS.test(status) || reply === 556 ? addressRefused : messageRefused;
    case "EMESSAGE": return senderRefused ? broken("posting_forbidden", false) : messageRefused;
    default: throw error;
  }
}
