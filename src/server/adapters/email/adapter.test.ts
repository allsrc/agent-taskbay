import { createServer, type AddressInfo, type Socket } from "node:net";
import tls from "node:tls";
import type { SMTPServerOptions } from "smtp-server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Failed, Notice, OpenChannel } from "../../application/ports/channels";
import type { Json } from "../../domain/channel-model";
import { channelAdapters } from "../../runtime/channels/wiring";
import { emailAdapter } from "./adapter";
import { certificateFor, readMail, refuse, startMailServer } from "./mail-server.test.support";
import { failureOf, login, send, smtpOptions } from "./smtp";

const HOST = "smtp.example.com", certificate = certificateFor(HOST);
tls.setDefaultCACertificates([...tls.getCACertificates("default"), certificate.cert]);

const MINUTE = 60_000, DANA = "dana@example.com", PASSWORD = "password-of-the-relay";
const channel = (over: Json = {}, secret: Json = { password: PASSWORD }): OpenChannel => ({ id: "c", version: 1, origin: "https://taskbay.example.com", secret,
  config: { host: HOST, port: 587, user: "taskbay", from: "taskbay@example.com", fromName: "Agent Taskbay", domains: ["example.com"], ...over } });
const notice = (over: Partial<Notice> = {}): Notice => ({ id: "9f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a22", title: "Approval needed", detail: null, facts: [["Agent", "Refund agent"]], url: "https://taskbay.example.com/approvals/1", ...over });
const going = () => new AbortController().signal;

const LOGIN_REFUSED: Failed = { kind: "broken", code: "login_refused", checkShows: true }, INSECURE: Failed = { kind: "broken", code: "no_secure_connection", checkShows: true }, SENDER_REFUSED: Failed = { kind: "broken", code: "posting_forbidden", checkShows: false };
const ADDRESS_REFUSED: Failed = { kind: "unreachable", code: "address_refused" }, MESSAGE_REFUSED: Failed = { kind: "refused", code: "message_refused" };
const NOT_TAKEN: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: false }, UNKNOWN: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: true }, NOT_CONNECTED: Failed = { kind: "retry", code: "not_connected", mayHaveArrived: false };

const closing: Array<() => Promise<void>> = [];
let logged: string[];
beforeEach(() => { logged = []; vi.spyOn(console, "warn").mockImplementation((line: string) => { logged.push(line); }); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const close of closing.splice(0)) await close(); });

const mailServer = async (options: Parameters<typeof startMailServer>[0] = {}) => { const server = await startMailServer({ ...certificate, ...options }); closing.push(server.close); return server; };
const GREETING = "220 mail ESMTP\r\n";
/** A server that says only what `talk` makes it say, before any TLS, or over TLS from the start. `heard` is everything that came, `open` how many connections there are. */
const bareServer = async (talk: (socket: Socket, said: string) => void, greeting: string | ((socket: Socket) => void) = GREETING, secure = false) => {
  const sockets = new Set<Socket>(), heard: string[] = [];
  const serve = (socket: Socket) => {
    sockets.add(socket); socket.on("error", () => undefined); socket.on("close", () => sockets.delete(socket));
    if (typeof greeting === "string") socket.write(greeting); else greeting(socket);
    socket.on("data", (data) => { heard.push(data.toString("latin1")); talk(socket, data.toString("latin1")); });
  };
  const server = secure ? tls.createServer(certificate, serve) : createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => new Promise((resolve) => { server.close(() => resolve()); for (const socket of sockets) socket.destroy(); }));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, heard, open: () => sockets.size };
};
const notify = ({ origin }: { origin: string }, over: { channel?: OpenChannel; to?: string; notices?: Notice[]; signal?: AbortSignal } = {}) =>
  emailAdapter({ testOrigin: origin }).notify(over.channel ?? channel(), { conversation: over.to ?? DANA }, over.notices ?? [notice()], over.signal ?? going());
const check = ({ origin }: { origin: string }, open = channel()) => emailAdapter({ testOrigin: origin }).check(open, going());

describe("what the mail server says", () => {
  /** Where in the session it is said. */
  const at = { login: (error) => ({ onAuth: (_auth, _session, done) => done(error) }), sender: (error) => ({ onMailFrom: (_address, _session, done) => done(error) }),
    recipient: (error) => ({ onRcptTo: (_address, _session, done) => done(error) }), content: (error) => ({ received: (answer) => answer(error) }) } satisfies Record<string, (error: Error) => Parameters<typeof startMailServer>[0]>;
  it.each<[what: string, where: keyof typeof at, reply: number, text: string, expected: Failed]>([
    ["an unknown mailbox", "recipient", 550, "5.1.1 No such user", ADDRESS_REFUSED],
    ["a domain that takes no mail", "recipient", 556, "Domain does not accept mail", ADDRESS_REFUSED],
    ["a policy", "recipient", 550, "5.7.1 Not allowed by policy", MESSAGE_REFUSED],
    ["not now, for this address", "recipient", 450, "4.2.1 Try again later", NOT_TAKEN],
    ["a full mailbox", "recipient", 552, "5.2.2 mailbox full", MESSAGE_REFUSED],
    ["spam", "content", 554, "5.7.1 Message rejected as spam", MESSAGE_REFUSED],
    ["a fault of its own", "content", 451, "4.3.0 Local error in processing", NOT_TAKEN],
    ["a sender it does not take", "sender", 553, "5.7.1 Sender address rejected", SENDER_REFUSED],
    ["a login it wants and did not get", "sender", 530, "5.7.57 Client not authenticated to send mail", SENDER_REFUSED],
    ["a sender that is not ours", "content", 550, "5.7.60 Client does not have permissions to send as this sender", SENDER_REFUSED],
    ["too many errors before, at Exchange", "content", 550, "5.2.252 SendAsDenied", SENDER_REFUSED],
    ["our own mailbox is full, at Exchange", "content", 554, "5.2.2 mailbox full; STOREDRV.Submission.Exception", SENDER_REFUSED],
    ["High Volume Email without billing", "content", 550, "5.2.241 Billing is not set up", SENDER_REFUSED],
    ["an unknown network, at Google", "recipient", 550, "5.7.1 Invalid credentials for relay [192.0.2.1].", SENDER_REFUSED],
    ["a relay that is closed for us, at Google", "recipient", 550, "5.7.0 Email relay denied [192.0.2.1].", SENDER_REFUSED],
    ["an unknown network, at Postfix", "recipient", 554, "5.7.1 <dana@example.com>: Relay access denied", SENDER_REFUSED],
    ["an unknown network, at Exchange", "recipient", 550, "5.7.54 SMTP; Unable to relay recipient in non-accepted domain", SENDER_REFUSED],
    ["an unknown network, at sendmail", "recipient", 550, "5.7.1 Relaying denied. Proper authentication required.", SENDER_REFUSED],
    ["a sender that belongs to another login, at Postfix, which says so this late", "recipient", 553, "5.7.1 <taskbay@example.com>: Sender address rejected: not owned by user taskbay", SENDER_REFUSED],
    ["a network that it does not let in, at Postfix", "recipient", 554, "5.7.1 <unknown[192.0.2.1]>: Client host rejected: Access denied", SENDER_REFUSED],
    ["a network that is on a list", "recipient", 554, "5.7.1 Service unavailable; Client host [192.0.2.1] blocked using list.example.net", SENDER_REFUSED],
    ["the name we greet with, at Postfix", "recipient", 550, "5.7.1 <example.com>: Helo command rejected: Host not found", SENDER_REFUSED],
    ["an unknown network, at Exim", "recipient", 550, "relay not permitted", SENDER_REFUSED],
    ["an unknown network, at Postfix, which asks to try again", "recipient", 454, "4.7.1 <dana@example.com>: Relay access denied", SENDER_REFUSED],
    ["a login it wants, and says so this late", "recipient", 530, "Authentication required", SENDER_REFUSED],
    ["a password where Microsoft takes none any more", "content", 550, "5.7.30 Basic authentication is not supported for Client Submission.", SENDER_REFUSED],
    ["a sender that is not verified, at Amazon SES", "content", 554, "Message rejected: Email address is not verified. The following identities failed the check in region EU-WEST-1: taskbay@example.com", SENDER_REFUSED],
    ["a login that may not send, at Amazon SES", "content", 554, "Access denied: User taskbay is not authorized to perform ses:SendRawEmail on resource example.com", SENDER_REFUSED],
    ["an account that is paused, at Amazon SES", "content", 554, "Message rejected: Sending paused for this account.", SENDER_REFUSED],
    ["today's limit of Exchange", "content", 554, "5.2.0 STOREDRV.Submission.Exception:SubmissionQuotaExceededException", { kind: "later", afterMs: 60 * MINUTE }],
    ["the same in other words", "content", 550, "5.2.2 Submission quota exceeded", { kind: "later", afterMs: 60 * MINUTE }],
    ["today's recipients, at Exchange", "content", 550, "5.1.90 Your message can't be sent because you've reached your daily limit", { kind: "later", afterMs: 60 * MINUTE }],
    ["today's limit of a user, at Google", "recipient", 550, "5.4.5 Daily user sending limit exceeded", { kind: "later", afterMs: 60 * MINUTE }],
    ["today's limit of the relay, at Google", "content", 550, "5.7.1 Daily SMTP relay sending limit exceeded for this customer.", { kind: "later", afterMs: 60 * MINUTE }],
    ["today's limit of an account, at Amazon SES", "content", 454, "Throttling failure: Daily message quota exceeded", { kind: "later", afterMs: 60 * MINUTE }],
    ["too fast for the relay, at Google", "recipient", 450, "4.2.1 Peak SMTP relay limit exceeded for customer.", { kind: "later", afterMs: 10 * MINUTE }],
    ["too fast, and it hangs up", "content", 421, "4.7.28 Unusual rate of mail", { kind: "later", afterMs: 10 * MINUTE }],
    ["too many connections", "content", 432, "4.3.2 Concurrent connections limit exceeded.", { kind: "later", afterMs: MINUTE }],
    ["it is shutting down", "content", 421, "4.3.0 Service shutting down", NOT_TAKEN],
    ["a wrong password", "login", 535, "5.7.3 Authentication unsuccessful", LOGIN_REFUSED],
    ["a login that is busy", "login", 454, "4.7.0 Temporary authentication failure", NOT_TAKEN],
  ])("%s", async (_what, where, reply, text, expected) => {
    const server = await mailServer(at[where](refuse(reply, text)));
    expect(await notify(server)).toEqual(expected);
    expect(server.calls(), "one call").toBe(1);
    const [, status] = /^(\d\.\d+\.\d+)/.exec(text) ?? [], words = text.replace(/^[\d.]+ /, "");
    expect(logged).toEqual([expect.stringMatching(new RegExp(`^\\[agent-taskbay\\] the mail server did not take a call: [A-Z ]+${reply}${status ? ` ${status.replaceAll(".", "\\.")}` : ""}$`))]);
    expect(logged[0]).not.toContain(words);
  });

  it("is not misread because of the address that it repeats", async () => {
    const server = await mailServer(at.recipient(refuse(550, "5.1.1 <storedrv.submission@example.com>: Recipient address rejected: User unknown")));
    expect(await notify(server, { to: "storedrv.submission@example.com" })).toEqual(ADDRESS_REFUSED);
  });
  it.each([["454 4.7.0 TLS not available due to temporary reason", NOT_TAKEN], ["421 4.3.2 Service shutting down", { kind: "later", afterMs: MINUTE }]])("has no TLS for the moment, and nothing is wrong with its certificate: %s", async (reply, expected) => {
    const server = await bareServer((socket, said) => socket.write(said.startsWith("EHLO") ? "250-mail\r\n250 STARTTLS\r\n" : `${reply}\r\n`));
    expect([await notify(server), await check(server)]).toEqual([expected, expected]);
  });
  it("refuses us at the door, which a check shows too", async () => {
    const server = await bareServer((socket) => socket.end(), "554 5.7.1 Client host [192.0.2.1] blocked\r\n"), blocked = { kind: "broken", code: "posting_forbidden", checkShows: true };
    expect([await notify(server), await check(server)]).toEqual([blocked, blocked]);
  });
  it("says nothing any more", async () => {
    const silent = await mailServer({ received: () => undefined }), mute = await bareServer(() => undefined, ""), dies = await mailServer({ received: () => dies.drop() }), hangsUp = await bareServer((socket) => socket.destroy());
    const mail = { id: "1", from: { name: "Agent Taskbay", address: "taskbay@example.com" }, to: DANA, subject: "s", text: "t", html: "<p>t</p>" };
    // With shorter times, or this test would take two minutes.
    const sending = ({ origin }: { origin: string }, times = {}) => send({ ...smtpOptions(channel(), origin), ...times }, mail, going()).then(() => "sent", failureOf);
    expect(await sending(silent, { socketTimeout: 1500 }), "after the content").toEqual(UNKNOWN);
    expect(await sending(mute, { greetingTimeout: 100 }), "before the greeting").toEqual(NOT_CONNECTED);
    expect(await sending(dies), "dead after the content").toEqual(UNKNOWN);
    expect(await sending(hangsUp), "dead before it").toEqual(NOT_TAKEN);
    expect(await login({ ...smtpOptions(channel(), mute.origin), greetingTimeout: 100 }, going()).catch(failureOf)).toEqual(NOT_CONNECTED);
  });
  // Only the content can arrive. What ends before it is sent again as often as it takes, and never counts as a mail that somebody may have.
  const NEVER = () => undefined, dies = (socket: Socket) => socket.destroy(), startTls = (then: (socket: Socket) => void) => (socket: Socket, said: string) => { if (/^(EHLO|STARTTLS)/.test(said)) socket.write(said.startsWith("EHLO") ? "250-mail\r\n250 STARTTLS\r\n" : "220 Go ahead\r\n"); else then(socket); };
  it.each<[when: string, server: () => ReturnType<typeof bareServer>, port?: number]>([
    ["before its greeting, as with nothing behind a load balancer", () => bareServer(NEVER, (socket) => socket.end())], ["before its greeting, with a reset", () => bareServer(NEVER, (socket) => socket.resetAndDestroy())],
    ["after its greeting", () => bareServer(NEVER, (socket) => socket.end(GREETING))], ["while TLS starts at port 587", () => bareServer(startTls(dies))], ["while TLS starts at port 587, politely", () => bareServer(startTls((socket) => socket.end()))], ["while TLS starts at port 465", () => bareServer(dies, ""), 465],
  ])("hangs up %s, and nothing has arrived", async (_when, start, port = 587) => {
    const server = await start(), open = channel({ port });
    expect([await notify(server, { channel: open }), await check(server, open)]).toEqual([NOT_TAKEN, NOT_TAKEN]);
  });
  it.each(["onAuth", "onMailFrom", "onRcptTo"] as const)("hangs up or is too slow during the session, and nothing has arrived: %s", async (step) => {
    const stop = new AbortController(), dead = await mailServer({ [step]: () => dead.drop() }), slow = await mailServer({ [step]: () => stop.abort() });
    expect([await notify(dead), await notify(slow, { signal: stop.signal })]).toEqual([NOT_TAKEN, NOT_TAKEN]);
  });
  it("is too slow after the content, which may have arrived", async () => {
    const stop = new AbortController(), server = await mailServer({ received: () => stop.abort() });
    expect(await notify(server, { signal: stop.signal })).toEqual(UNKNOWN);
  });
  it("is not asked at all after a stop", async () => {
    const server = await mailServer();
    expect([await notify(server, { signal: AbortSignal.abort() }), await emailAdapter({ testOrigin: server.origin }).check(channel(), AbortSignal.abort())]).toEqual([NOT_TAKEN, NOT_TAKEN]);
    expect([server.calls(), logged]).toEqual([0, []]);
  });
  it("has a name that nobody knows, or an address that cannot be reached", () => {
    expect(failureOf(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "EDNS", originalCode: "ENOTFOUND", command: "CONN" }))).toEqual(NOT_CONNECTED);
    for (const originalCode of ["ECONNREFUSED", "ETIMEDOUT", "ENETDOWN", "EACCES", "EMFILE"]) {
      expect(failureOf(Object.assign(new Error(`connect ${originalCode}`), { code: "ESOCKET", originalCode, syscall: "connect", command: "CONN" })), originalCode).toEqual(NOT_CONNECTED);
      // With several addresses Node puts one error for each into one without a `syscall`.
      expect(failureOf(Object.assign(new AggregateError([]), { code: "ESOCKET", originalCode, command: "CONN" })), originalCode).toEqual(NOT_CONNECTED);
    }
  });
  it("is left at once, also when it does not answer our goodbye", async () => {
    const server = await bareServer((socket, said) => { if (!said.startsWith("QUIT")) socket.write(said.startsWith("EHLO") ? "250-mail\r\n250 AUTH PLAIN\r\n" : "235 2.7.0 Welcome\r\n"); }, GREETING, true);
    expect(await check(server, channel({ port: 465 }))).toEqual({ kind: "ok", config: {} });
    await vi.waitFor(() => expect([server.open(), server.heard.at(-1)]).toEqual([0, "QUIT\r\n"]), { timeout: 2000 });
  });
});

describe("a fault of our own", () => {
  it("is thrown, because a refusal would be final", () => {
    for (const error of [new TypeError("x is not a function"), Object.assign(new Error("Invalid configuration"), { code: "ECONFIG" })]) expect(() => failureOf(error)).toThrow(error);
  });
});

describe("a connection that nobody reads along", () => {
  it("is refused where TLS was taken out, before the login and the mail", async () => {
    // As somebody in between would do it: the server never hears of it, and the client sees a server without TLS that wants the password.
    const server = await bareServer((socket, said) => socket.write(said.startsWith("EHLO") ? "250-mail\r\n250 AUTH PLAIN\r\n" : said.startsWith("STARTTLS") ? "502 5.5.1 Not implemented\r\n" : "250 2.0.0 OK\r\n"));
    expect([await notify(server), await check(server)]).toEqual([INSECURE, INSECURE]);
    expect(server.heard.join("")).toBe("EHLO example.com\r\nSTARTTLS\r\n".repeat(2));
  });
  it.each<[what: string, options: SMTPServerOptions]>([["nobody vouches for", certificateFor(HOST)], ["belongs to another server", certificateFor("smtp.elsewhere.test")]])("is refused with a certificate that %s", async (_what, options) => {
    for (const secure of [false, true]) {
      const server = await mailServer({ ...options, secure });
      expect(await notify(server, { channel: channel({ port: secure ? 465 : 587 }) }), secure ? "465" : "587").toEqual(INSECURE);
      expect(server.mails).toEqual([]);
    }
  });
  it("is refused also where the operator switched that check off for the whole process", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0"); vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    for (const secure of [false, true]) {
      const logins: string[] = [], server = await mailServer({ ...certificateFor("smtp.elsewhere.test"), secure, onAuth: ({ username }, _session, done) => { logins.push(username!); done(null, { user: username }); } }), open = channel({ port: secure ? 465 : 587 });
      expect([await notify(server, { channel: open }), await check(server, open)], secure ? "465" : "587").toEqual([INSECURE, INSECURE]);
      expect([server.mails, logins]).toEqual([[], []]);
    }
  });
  it("starts with TLS at port 465, and changes to it at port 587", async () => {
    for (const port of [465, 587]) {
      const server = await mailServer({ secure: port === 465 });
      expect([await check(server, channel({ port })), await notify(server, { channel: channel({ port }) })]).toEqual([{ kind: "ok", config: {} }, { kind: "sent", message: null }]);
      expect(server.mails).toMatchObject([{ secure: true, user: "taskbay" }]);
      expect(await notify(server, { channel: channel({ port: port === 465 ? 587 : 465 }), signal: AbortSignal.timeout(500) }), "the other port is not tried").not.toMatchObject({ kind: "sent" });
    }
  });
});

describe("the login", () => {
  it("is never left out because the server does not ask for it", async () => {
    const server = await mailServer({ disabledCommands: ["AUTH"] });
    expect([await notify(server), await check(server)]).toEqual([LOGIN_REFUSED, LOGIN_REFUSED]);
    expect(server.mails).toEqual([]);
  });
  it("is not made up when the password is missing", async () => {
    const server = await mailServer();
    for (const secret of [{}, { password: "" }] as Json[]) expect([await notify(server, { channel: channel({}, secret) }), await check(server, channel({}, secret))]).toEqual([LOGIN_REFUSED, LOGIN_REFUSED]);
    expect(server.mails).toEqual([]);
  });
  it("is not needed where the server knows this network", async () => {
    const server = await mailServer({ onAuth: (_auth, _session, done) => done(refuse(535, "5.7.8 No logins here")) }), open = channel({ user: null }, {});
    expect([await check(server, open), await notify(server, { channel: open })]).toEqual([{ kind: "ok", config: {} }, { kind: "sent", message: null }]);
    expect(server.mails).toMatchObject([{ user: null, secure: true }]);
  });
});

describe("the mail", () => {
  it("can leave only where the operator allowed a mail server", () => {
    const adapters = (emailHosts: string[]) => channelAdapters({ webhook: true, slack: false, teams: false, emailHosts, testOrigin: null });
    expect([adapters([]).email, adapters([HOST]).email?.kind]).toEqual([undefined, "email"]);
  });
  it("leaves no faster than every provider allows, and is given up before a worker loses its turn", () => {
    expect(emailAdapter({ testOrigin: null })).toMatchObject({ kind: "email", noticesPerMessage: 20, pace: { postMs: MINUTE / 25 } });
    const { greetingTimeout, connectionTimeout, socketTimeout } = smtpOptions(channel(), null), times = [greetingTimeout!, connectionTimeout!, socketTimeout!, 180_000 - 15_000];
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
  it("goes to one person, from the sender, and says that a program wrote it", async () => {
    const server = await mailServer();
    await notify(server, { channel: channel({ fromName: "Müller, Approvals" }) });
    const [mail] = server.mails, { headers } = readMail(mail!.raw);
    expect(mail).toMatchObject({ from: "taskbay@example.com", to: [DANA], helo: "example.com" });
    expect(Object.fromEntries([...headers].filter(([name]) => !["date", "mime-version", "content-type"].includes(name)))).toEqual({ from: expect.stringMatching(/^"?Müller, Approvals"? <taskbay@example\.com>$/), to: DANA, subject: "Approval needed",
      "message-id": "<9f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a22@example.com>", "auto-submitted": "auto-generated", "x-auto-response-suppress": "OOF, AutoReply" });
  });
  it("keeps its ID when it is sent again, in whatever order, and has another one when it says something else", async () => {
    const server = await mailServer(), [one, two, three] = ["1", "2", "3"].map((id) => notice({ id }));
    for (const notices of [[one!], [one!, two!], [two!, one!], [one!, three!], [one!]]) await notify(server, { notices });
    const [alone, both, again, others, aloneAgain] = server.mails.map(({ raw }) => readMail(raw).headers.get("message-id"));
    expect([again, aloneAgain]).toEqual([both, alone]); expect(new Set([alone, both, others]).size).toBe(3);
  });
  it("goes nowhere when the address is two, or no longer in a domain that is allowed", async () => {
    const server = await mailServer(), wrong = { kind: "unreachable", code: "wrong_domain" };
    expect(await notify(server, { to: "x@elsewhere.test,dana@example.com" })).toEqual(ADDRESS_REFUSED);
    expect(await notify(server, { to: "dana@example.com>\r\nRCPT TO:<x@example.com" })).toEqual(ADDRESS_REFUSED);
    expect([await notify(server, { channel: channel({ domains: ["example.org"] }) }), await notify(server, { to: "dana@sub.example.com" })]).toEqual([wrong, wrong]);
    expect(server.mails).toEqual([]);
  });
});

describe("an address that somebody typed", () => {
  const locate = (who: string, domains = ["example.com"]) => emailAdapter({ testOrigin: null }).locate(channel({ domains }), who, going());
  it("is one mailbox, however it is written, so that it cannot be linked or sent a code as several", async () => {
    for (const who of [DANA, " Dana@Example.COM ", "DANA@example.com"]) expect(await locate(who), who).toEqual({ kind: "located", externalId: DANA, address: { conversation: DANA }, label: DANA });
  });
  it("is compared with the whole domain", async () => {
    for (const who of ["dana@notexample.com", "dana@example.com.test", "dana@mail.example.com", "dana@example.co"]) expect(await locate(who), who).toEqual({ kind: "unreachable", code: "wrong_domain" });
    expect(await locate("dana@example.org", ["example.com", "example.org"])).toMatchObject({ kind: "located" });
  });
});
