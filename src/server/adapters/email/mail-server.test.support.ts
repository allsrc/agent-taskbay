import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type { AddressInfo, Socket } from "node:net";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts), { length } = body;
  return Buffer.concat([Buffer.from(length < 128 ? [tag, length] : length < 256 ? [tag, 0x81, length] : [tag, 0x82, length >> 8, length & 255]), body]);
};
const SEQUENCE = 0x30, hex = (text: string) => Buffer.from(text, "hex"), ecdsaWithSha256 = der(SEQUENCE, hex("06082a8648ce3d040302"));
/** A certificate for one name that signs itself, good for today. Node can read certificates and cannot make one. */
export function certificateFor(name: string): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" }), day = (days: number) => der(0x17, Buffer.from(`${new Date(Date.now() + days * 86_400_000).toISOString().slice(2, 19).replace(/[-:T]/g, "")}Z`));
  const who = der(SEQUENCE, der(0x31, der(SEQUENCE, hex("0603550403"), der(0x0c, Buffer.from(name))))), names = der(SEQUENCE, hex("0603551d11"), der(0x04, der(SEQUENCE, der(0x82, Buffer.from(name)))));
  const content = der(SEQUENCE, hex("a003020102"), der(0x02, Buffer.from([1]), randomBytes(8)), ecdsaWithSha256, who, der(SEQUENCE, day(-1), day(1)), who, publicKey.export({ type: "spki", format: "der" }), der(0xa3, der(SEQUENCE, names)));
  const cert = der(SEQUENCE, content, ecdsaWithSha256, der(0x03, Buffer.from([0]), sign("sha256", content, privateKey)));
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), cert: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64").replace(/.{64}/g, "$&\n").trim()}\n-----END CERTIFICATE-----\n` };
}

export interface Received { raw: string; from: string; to: string[]; secure: boolean; user: string | null; helo: string }
/** What the server answers instead of accepting, for example `refuse(550, "5.1.1 No such user")`. */
export const refuse = (responseCode: number, text: string) => Object.assign(new Error(text), { responseCode });

/** A real mail server in this process. It takes a login that fits and every mail, unless `options` say something else. */
export async function startMailServer({ received, ...options }: SMTPServerOptions & {
  /** After a mail came in, in the place of accepting it. */
  received?(answer: (error?: Error) => void): void }) {
  const mails: Received[] = [], sockets = new Set<Socket>();
  const server = new SMTPServer({ authOptional: true, disableReverseLookup: true, greetingDelay: 0, closeTimeout: 50, onAuth: ({ username }, _session, done) => done(null, { user: username }),
    onData(stream, { envelope, secure, user, clientHostname, hostNameAppearsAs }, done) {
      const parts: Buffer[] = [];
      stream.on("data", (part: Buffer) => parts.push(part));
      stream.on("end", () => {
        mails.push({ raw: Buffer.concat(parts).toString("utf8"), from: envelope.mailFrom ? envelope.mailFrom.address : "", to: envelope.rcptTo.map(({ address }) => address), secure, user: typeof user === "string" ? user : null, helo: String(hostNameAppearsAs || clientHostname) });
        if (received) received(done); else done(null, "queued");
      });
    }, ...options });
  // A client that does not trust the certificate, and one that stops, are reported here.
  server.on("error", () => undefined);
  let calls = 0;
  const listening = server.listen(0, "127.0.0.1");
  listening.on("connection", (socket: Socket) => { calls++; sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>((resolve) => listening.once("listening", resolve));
  return {
    mails, calls: () => calls, origin: `http://127.0.0.1:${(listening.address() as AddressInfo).port}`,
    /** The server dies, or the network does. */
    drop: () => { for (const socket of sockets) socket.destroy(); },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); for (const socket of sockets) socket.destroy(); }),
  };
}

// ---- reading a mail

const words = (header: string) => header.replace(/\?=\s+=\?/g, "?==?").replace(/=\?utf-8\?([BQ])\?([^?]*)\?=/gi, (_, kind: string, text: string) => kind.toUpperCase() === "B" ? Buffer.from(text, "base64").toString("latin1") : quoted(text.replace(/_/g, " ")));
const quoted = (text: string) => text.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
const utf8 = (bytes: string) => Buffer.from(bytes, "latin1").toString("utf8");
const ENTITY: Readonly<Record<string, string>> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
/** What a mail program makes of it: the headers, the plain text, and the page as text and as its source. */
export function readMail(raw: string) {
  const split = (part: string) => { const at = part.indexOf("\r\n\r\n"), headers = new Map<string, string>();
    for (const line of part.slice(0, at).replace(/\r\n[ \t]+/g, " ").split("\r\n")) { const name = line.slice(0, line.indexOf(":")).toLowerCase(); if (headers.has(name)) throw new Error(`Two headers "${name}".`); headers.set(name, utf8(words(line.slice(name.length + 1).trim()))); }
    return { headers, body: part.slice(at + 4) }; };
  const { headers, body } = split(raw), boundary = /boundary="([^"]+)"/.exec(headers.get("content-type") ?? "")![1]!;
  const parts = new Map(body.split(`--${boundary}`).slice(1, -1).map((part) => { const { headers: own, body: content } = split(part.replace(/^\r\n/, "")), encoding = own.get("content-transfer-encoding");
    return [own.get("content-type")!.split(";")[0]!, utf8(encoding === "base64" ? Buffer.from(content, "base64").toString("latin1") : encoding === "quoted-printable" ? quoted(content) : content).replace(/\r\n/g, "\n")] as const; }));
  const html = parts.get("text/html")!, plain = parts.get("text/plain")!, read = (source: string) => source.replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITY[entity]!);
  return { headers, subject: headers.get("subject")!, plain, html, page: read(html.replace(/<head>[^]*<\/head>/, "").replace(/<br>|<\/(?:h2|p|th|td)>/g, "\n").replace(/<[^>]*>/g, "")).replace(/\n{2,}/g, "\n").trim(),
    /** What stands over a fact in the page, and before it in the plain text. */
    labels: { page: [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map(([, label]) => read(label!)), plain: [...plain.matchAll(/^([A-Z][a-z ]*): /gm)].map(([, label]) => label!) } };
}
