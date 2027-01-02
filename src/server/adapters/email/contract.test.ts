import { randomUUID } from "node:crypto";
import tls from "node:tls";
import type { OpenChannel } from "../../application/ports/channels";
import type { Json } from "../../domain/channel-model";
import { channelAdapterContract, PLATFORM_TEXT, type AdapterHarness, type Fault } from "../testing/channel-contract";
import { emailAdapter } from "./adapter";
import { certificateFor, readMail, refuse, startMailServer } from "./mail-server.test.support";

const HOST = "smtp.example.com", certificate = certificateFor(HOST);
tls.setDefaultCACertificates([...tls.getCACertificates("default"), certificate.cert]);

/** The adapter and a mail server in this process. `part`: which half of a mail the person reads. */
async function start(part: "page" | "plain"): Promise<AdapterHarness> {
  const typed: Json = { host: HOST, port: 587, user: "taskbay", from: "taskbay@example.com", fromName: "Agent Taskbay", domains: ["example.com", "example.org"] }, secret = { password: "password-of-the-relay" };
  const channel: OpenChannel = { id: randomUUID(), version: 1, origin: "https://taskbay.test", config: typed, secret }, who = "dana@example.com";
  let fault: { kind: Fault; left: number } | undefined, now: Fault | undefined, sends = false, taken: () => void;
  const says = (reply: number, status: string, about = "") => refuse(reply, `${status} <${about}>: ${PLATFORM_TEXT}`);
  const server = await startMailServer({ ...certificate, authOptional: false,
    onAuth({ username, password }, _session, done) {
      if (now === "login-refused" || username !== typed.user || password !== secret.password) return done(says(535, "5.7.8", username));
      if (now === "wait") return done(says(432, "4.3.2", username));
      // Before the content nothing can have arrived, so a mail is lost after it.
      if (!sends && (now === "server-error" || now === "accepted-then-lost")) return server.drop();
      if (sends || now !== "silent") done(null, { user: username });
    },
    onMailFrom({ address }, _session, done) { done(now === "posting-forbidden" ? says(550, "5.7.60", address) : undefined); },
    onRcptTo({ address }, _session, done) { done(now === "person-gone" || now === "conversation-gone" ? says(550, "5.1.1", address) : undefined); },
    received(answer) {
      if (now === "message-refused") { const [address] = server.mails.pop()!.to; return answer(says(554, "5.7.1", address)); }
      if (now === "server-error") { server.mails.pop(); return server.drop(); }
      if (now === "accepted-then-lost") return server.drop();
      if (now === "silent") taken(); else answer();
    } });
  const near = emailAdapter({ testOrigin: server.origin }), nowhere = await startMailServer({}), far = emailAdapter({ testOrigin: nowhere.origin });
  await nowhere.close();
  /** The fault of this call, and the adapter for it: the real one, or one whose mail server is not there. */
  const next = (posts: boolean) => { sends = posts; now = fault?.left && (posts || fault.kind !== "posting-forbidden") ? fault.kind : undefined; if (fault && now) fault.left--; return now === "not-connected" ? far : near; };
  return {
    adapter: { ...near, check: (...call) => next(false).check(...call), notify: (open, address, notices, signal) => {
      const adapter = next(true), stop = new AbortController(), silent = now === "silent";
      // "Silent" is a server that has the mail. Before that nothing can have arrived, so a stop waits for it.
      const has = new Promise<void>((resolve) => { taken = resolve; });
      signal.addEventListener("abort", () => { void has.then(() => stop.abort()); });
      return adapter.notify(open, address, notices, silent ? stop.signal : signal);
    } },
    channel, typed, who, address: { conversation: who }, altered: [], workspace: null, asksPlatform: false, namesWait: false,
    // The stand-in has a certificate for one name only, as another server would.
    elsewhere: [{ host: "smtp.elsewhere.test" }, "no_secure_connection"],
    strangers: ["dana@elsewhere.test", "dana@sub.example.com", "dana@notexample.com", "dana@example.com@elsewhere.test", "dana@elsewhere.test,x@example.com", "dana", "example.com", "", "Dana <dana@example.com>", `${"d".repeat(65)}@example.com`, "d\u00E4na@example.com"].map((address) => [address, "wrong_domain"] as const),
    nameShown: (name) => name.includes("://") ? "an agent" : name,
    platform: {
      fail: (kind, times = 1) => { fault = { kind, left: times }; },
      messages: () => server.mails.map(({ raw, to }, index) => { const mail = readMail(raw);
        return { ref: { conversation: to.join(), message: String(index) }, text: mail[part], labels: mail.labels[part], preview: `${mail.subject}\n${mail[part].slice(0, 100)}`, buttons: [], sent: `${mail.subject}\n${part === "page" ? mail.html : mail.plain}` }; }),
      press: () => { throw new Error("A mail has no buttons."); },
      calls: server.calls,
    },
    close: server.close,
  };
}

channelAdapterContract("email, as a page", () => start("page"));
channelAdapterContract("email, as plain text", () => start("plain"));
