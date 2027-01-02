import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { oneLine, type CardView } from "../../domain/card-view";
import type { Json, MessageRef, PersonalChannelKind, ProblemCode } from "../../domain/channel-model";
import { InboundRefused, type ChannelAdapter, type ChatAdapter, type Failed, type Inbound, type Notice, type OpenChannel, type SignedRequest } from "../../application/ports/channels";
import { PLATFORM_TEXT, WAIT_MS, type AdapterHarness, type Button, type Fault } from "./channel-contract";

const LIMIT = 3000;
/** Like a chat app that draws short names as pictures. */
const EMOJI = /:(?!\d\d:)[a-z0-9_+'-]+:/;

interface Shown { ref: MessageRef; text: string; labels: string[]; preview: string; buttons: Button[]; value: string;
  /** What nobody sees: the addresses behind the buttons, and which edition of a card it is. */
  behind: string }
type Answer = { status: number; retryAfterMs?: number; error?: "login" | "forbidden" | "nobody" | "guest" | "no_person" | "bad_message" | "no_message" | "no_conversation";
  /** What it says beside an error. Like a real platform it repeats whom or which conversation the call was about, so nobody logs it. */
  words?: string };
/** Nothing left this process, or the answer never came. */
class Unanswered extends Error { constructor(readonly sent: boolean) { super("No answer."); } }
/** What the platform does to one outbound connection. */
interface Line { greeted(): void; replaced(): void; lost(): void; deliver(request: SignedRequest): Promise<boolean> }

export interface FakeOptions {
  /** Who is on the platform: what one types, and the ID of the account. The conversation with somebody is `D-<ID>`. Mail knows addresses only. */
  people?: Readonly<Record<string, string>>;
  /** What one types for somebody who is there and is no member. */
  guests?: readonly string[];
  pace?: ChannelAdapter["pace"];
}
/** What a check finds. */
const FOUND: Readonly<Record<PersonalChannelKind, Json>> = { slack: { appId: "A-FAKE", teamId: "W-FAKE", teamName: "Acme" }, teams: {}, email: {} };
/** Settings that an administrator could have typed. */
const TYPED: Readonly<Record<PersonalChannelKind, Json>> = { slack: { receive: "address" }, teams: { appId: "0f8fad5b-d9cb-469f-a165-70867728950e", tenantId: "7c9e6679-7425-40de-944b-e07fc1f90ae7" },
  email: { host: "smtp.example.com", port: 587, user: "taskbay", from: "taskbay@example.com", fromName: "Taskbay", domains: ["example.com"] } };
/** A mail server does not say how long to wait. */
const MAIL_WAIT_MS = 600_000;
const NOBODY = "nobody@example.com", OUTSIDE = "dana@elsewhere.test";
/** A server that is not there, and a tenant that does not know the app. */
const ELSEWHERE: Readonly<Record<PersonalChannelKind, AdapterHarness["elsewhere"]>> = { slack: null, teams: [{ tenantId: "00000000-0000-4000-8000-000000000000" }, "login_refused"], email: [{ host: "smtp.elsewhere.test" }, "not_connected"] };
export type FakeChannel = AdapterHarness & { platform: Required<AdapterHarness["platform"]> };

/**
 * A platform in memory, and an adapter for it, for tests of everything above the adapters. It passes the shared suite. Slack and Teams have
 * cards and presses; email has neither, and does not know who exists. Store `channel.config` and `channel.secret` to make a stored channel
 * talk to it. With another `teamId` in them a check finds `other_workspace`, with another mail server nobody answers, and another tenant refuses
 * the login.
 */
export function fakeChannel(kind: PersonalChannelKind = "slack", { people = { "dana@example.com": "U-DANA" }, guests = ["guest@example.com"], pace = { postMs: 0, updateMs: 0 } }: FakeOptions = {}): FakeChannel {
  const mail = kind === "email", home = kind === "teams" ? "tenantId" : "teamId", config: Json = { ...TYPED[kind], ...FOUND[kind] };
  const channel: OpenChannel = { id: randomUUID(), version: 1, origin: "https://taskbay.test", config, secret: { token: "token-of-the-fake", signing: "signing-secret-of-the-fake" } };
  const messages: Shown[] = [];
  let fault: { kind: Fault; left: number } | undefined, calls = 0, line: Line | undefined, greets = true;

  // ---- the platform

  /** One request to the platform. `work` is what it does when it accepts, `about` the person or the conversation. `posts`: it is about a message. Whoever may not write can still sign in. */
  async function call(open: OpenChannel, signal: AbortSignal, work: () => Answer, about: string, posts: boolean): Promise<Answer> {
    if (mail && open.config.host !== config.host) throw new Unanswered(false);
    calls++;
    const words = `${PLATFORM_TEXT} ${about}`, now = fault?.left && (posts || fault.kind !== "posting-forbidden") ? fault.kind : undefined;
    if (fault && now) fault.left--;
    if (signal.aborted || now === "not-connected") throw new Unanswered(false);
    if (now === "silent") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Unanswered(true)), { once: true }));
    if (now === "login-refused" || open.secret.token !== channel.secret.token || (kind === "teams" && open.config[home] !== config[home])) return { status: 401, error: "login", words };
    if (now === "wait") return { status: 429, ...(mail ? {} : { retryAfterMs: WAIT_MS }), words };
    if (now === "server-error") return { status: 500, words };
    const errors: Partial<Record<Fault, Answer["error"]>> = { "posting-forbidden": "forbidden", "person-gone": "no_person", "message-refused": "bad_message", "message-gone": "no_message", "conversation-gone": "no_conversation" };
    if (now && errors[now]) return { status: 400, error: errors[now], words };
    const answer = work();
    if (now === "accepted-then-lost") throw new Unanswered(true);
    return { words, ...answer };
  }
  const accept = (ref: MessageRef, content: Omit<Shown, "ref">, replace: boolean): Answer => {
    // The platform refuses what is too long, so an adapter that forgets to cut fails the suite.
    if (content.text.split("\n").some((line) => line.length > LIMIT) || content.preview.length > LIMIT) return { status: 400, error: "bad_message" };
    const at = messages.findIndex(({ ref: known }) => known.message === ref.message);
    if (replace && at < 0) return { status: 400, error: "no_message" };
    const shown = { ref, ...content, text: content.text.replace(new RegExp(EMOJI, "g"), "\u263A") };
    if (replace) messages[at] = shown; else messages.push(shown);
    return { status: 200 };
  };

  const dial = (next: Line) => { line = next; if (greets) next.greeted(); };

  // ---- the adapter

  const FAILED: Readonly<Record<NonNullable<Answer["error"]>, Failed>> = { login: { kind: "broken", code: "login_refused", checkShows: true }, forbidden: { kind: "broken", code: "posting_forbidden", checkShows: false },
    nobody: { kind: "unreachable", code: "nobody_found" }, guest: { kind: "unreachable", code: "not_a_member" }, no_person: { kind: "unreachable", code: mail ? "address_refused" : "person_gone" }, bad_message: { kind: "refused", code: "message_refused" }, no_message: { kind: "refused", code: "message_gone" }, no_conversation: { kind: "moved" } };
  /** The answer of the platform in our own words, or null when it was fine. */
  async function ask(open: OpenChannel, signal: AbortSignal, work: () => Answer, about = "", posts = false): Promise<Failed | null> {
    try {
      const answer = await call(open, signal, work, about, posts);
      // The code says less than the platform did. The log keeps the number and the name of the error, and never the words.
      if (answer.status !== 200) console.warn(`[agent-taskbay] ${kind} refused a call: ${answer.status} ${answer.error ?? ""}`);
      if (answer.status === 429) return { kind: "later", afterMs: answer.retryAfterMs ?? MAIL_WAIT_MS };
      if (answer.status >= 500) return { kind: "retry", code: "no_answer", mayHaveArrived: true };
      return answer.error ? FAILED[answer.error] : null;
    } catch (error) { return { kind: "retry", code: error instanceof Unanswered && !error.sent ? "not_connected" : "no_answer", mayHaveArrived: !(error instanceof Unanswered) || error.sent }; }
  }
  const publish = async (open: OpenChannel, conversation: string, content: Omit<Shown, "ref">, signal: AbortSignal, existing?: MessageRef) => {
    const ref = existing ?? { conversation, message: `M-${randomUUID()}` }, failed = await ask(open, signal, () => accept(ref, content, Boolean(existing)), conversation, true);
    return failed ?? { kind: "sent" as const, message: mail ? null : ref };
  };
  const card = (view: CardView): Omit<Shown, "ref"> => ({ behind: JSON.stringify([view.url, view.edition]), preview: [view.heading, oneLine(view.agentName, 200)].filter(Boolean).join(", "), value: `${view.clickKey}.${view.revision}`,
    labels: [...view.facts, ...(view.decide ?? [])].map(([label]) => label),
    text: [view.heading, oneLine(view.agentName, LIMIT), oneLine(view.title, LIMIT), ...view.facts.flatMap(([label, text]) => [label, oneLine(text, LIMIT)]), ...(view.note ? [oneLine(view.note, LIMIT)] : []), ...(view.expiresAt ? [`Expires ${view.expiresAt.toISOString()}`] : []), ...(view.decide ?? []).flatMap(([label, text]) => [label, text])].filter(Boolean).join("\n"),
    buttons: [...(view.decide ? ["approve", "reject"] as const : []), "open"] });
  /** A mail program makes a link of what looks like one. */
  const named = (text: string) => mail && /:\/\//.test(text) ? "an agent" : text;
  const notice = (notices: readonly Notice[]): Omit<Shown, "ref"> => ({ preview: "Agent Taskbay", value: "", buttons: mail ? [] : [...(notices.some(({ probe }) => probe) ? ["probe"] as const : []), "open"], behind: JSON.stringify(notices.map(({ url }) => url)), labels: notices.flatMap(({ facts }) => facts.map(([label]) => label)),
    text: notices.flatMap(({ title, detail, facts, url }) => [oneLine(title, LIMIT), ...(detail ? [oneLine(detail, LIMIT)] : []), ...facts.flatMap(([label, value]) => [label, oneLine(named(value), LIMIT)]), ...(mail ? [url] : [])]).join("\n") });

  const sign = (secret: string, time: string, body: string) => createHmac("sha256", secret).update(`${time}.${body}`).digest("hex");
  const refuse = (status: 400 | 401 | 403 = 401): never => { throw new InboundRefused(status); };
  interface Pressed { app: string; workspace: string; from: string; conversation: string; group: boolean; message: string; action: string; value: string; reason: string; id: string }
  const read = (body: Uint8Array): Pressed => {
    let pressed: Partial<Pressed> | null = null;
    try { pressed = JSON.parse(new TextDecoder().decode(body)) as Partial<Pressed>; } catch { /* Refused below. */ }
    if (!pressed || typeof pressed.action !== "string" || typeof pressed.from !== "string") return refuse(400);
    return pressed as Pressed;
  };
  /** What is checked whichever way it came in. */
  const inboundOf = (open: OpenChannel, body: Uint8Array): Inbound => {
    const pressed = read(body), { appId, [home]: at } = open.config;
    if (!appId || !at || pressed.app !== appId || pressed.workspace !== at || pressed.group) return refuse(403);
    if (pressed.action !== "approve" && pressed.action !== "reject") return { kind: "ignored" };
    const [clickKey, revision] = pressed.value.split(".");
    return { kind: "click", delivery: pressed.id, externalId: pressed.from, clickKey: clickKey ?? "", revision: Number(revision), approve: pressed.action === "approve", reason: pressed.reason, message: { conversation: pressed.conversation, message: pressed.message } };
  };

  const chat: ChatAdapter = {
    shows: (text) => text.length <= LIMIT - 300 && !EMOJI.test(text),
    post: (open, address, view, signal) => publish(open, address.conversation, card(view), signal),
    update: async (open, message, view, signal) => {
      const result = await publish(open, message.conversation, card(view), signal, message);
      return result.kind === "moved" || result.kind === "unreachable" ? { kind: "refused", code: "message_gone" } : result;
    },
    async receive(open, request, now) {
      const secret = open.secret.signing, time = request.header("x-fake-time") ?? "", given = Buffer.from(request.header("x-fake-signature") ?? "");
      if (typeof secret !== "string" || !secret) return refuse();
      const expected = Buffer.from(sign(secret, time, new TextDecoder().decode(request.body)));
      if (given.length !== expected.length || !timingSafeEqual(given, expected) || !(Math.abs(now.getTime() - Number(time)) <= 300_000)) return refuse();
      return inboundOf(open, request.body);
    },
    acknowledge: () => ({ status: 200, body: null }),
    async listen(open, on, signal) {
      let current: Line | undefined, ended!: (result: Failed) => void;
      const result = new Promise<Failed>((resolve) => { ended = resolve; });
      const end = (code: ProblemCode) => { if (current) void on.up(false).catch(() => undefined); current = undefined; ended({ kind: "retry", code, mayHaveArrived: false }); };
      const deliver = async (request: SignedRequest) => { try { return await on.received(inboundOf(open, request.body)) === "saved"; } catch { return false; } };
      /** Another connection takes over when it was greeted, and only then. */
      const connect = async (): Promise<Failed | null> => {
        const failed = await ask(open, signal, () => ({ status: 200 }));
        if (!failed) { const next: Line = { deliver, greeted: () => { const first = !current; current = next; if (first) void on.up(true).catch(() => undefined); }, replaced: () => { void connect(); }, lost: () => { if (current === next) end("not_connected"); } }; dial(next); }
        return failed;
      };
      const failed = await connect();
      if (failed) return failed;
      signal.addEventListener("abort", () => end("stopped"), { once: true });
      return result;
    },
  };
  const adapter: ChannelAdapter = {
    kind, pace, noticesPerMessage: mail ? 20 : 1,
    async check(open, signal) {
      const failed = await ask(open, signal, () => ({ status: 200 })), { teamId } = FOUND[kind];
      if (!failed && teamId && open.config.teamId && open.config.teamId !== teamId) return { kind: "broken", code: "other_workspace", checkShows: true };
      return failed ?? { kind: "ok", config: FOUND[kind] };
    },
    async locate(open, who, signal) {
      if (mail) return (open.config.domains as string[]).some((domain) => who.endsWith(`@${domain}`)) ? { kind: "located", externalId: who, address: { conversation: who }, label: who } : { kind: "unreachable", code: "wrong_domain" };
      const externalId = people[who] ?? Object.values(people).find((id) => id === who);
      const failed = await ask(open, signal, () => externalId ? { status: 200 } : { status: 400, error: guests.includes(who) ? "guest" : "nobody" }, who);
      return failed ?? { kind: "located", externalId: externalId!, address: { conversation: `D-${externalId}` }, label: `Label of ${externalId}` };
    },
    notify: (open, address, notices, signal) => publish(open, address.conversation, notice(notices), signal),
    ...(mail ? {} : { chat }),
  };

  const [who, externalId] = Object.entries(people)[0]!;
  return {
    adapter, channel, typed: TYPED[kind], who, address: { conversation: mail ? who : `D-${externalId}` }, altered: ["x".repeat(LIMIT), "delete :white_check_mark:"],
    workspace: kind === "slack" ? "teamId" : null, strangers: mail ? [[OUTSIDE, "wrong_domain"]] : [[NOBODY, "nobody_found"], ...guests.map((guest) => [guest, "not_a_member"] as const)], asksPlatform: !mail, elsewhere: ELSEWHERE[kind], namesWait: !mail, nameShown: named,
    platform: {
      fail: (next, times = 1) => { fault = { kind: next, left: times }; },
      messages: () => messages.map(({ ref, text, labels, preview, buttons, ...rest }) => ({ ref, text, labels: [...labels], preview, buttons: [...buttons], sent: [text, preview, buttons, rest.value, rest.behind].join("\n") })),
      calls: () => calls,
      press(ref, button, { reason = "", by, forge } = {}) {
        const message = messages.find(({ ref: known }) => known.message === ref.message);
        const pressed: Pressed = { app: forge === "app" ? "A-OTHER" : String(config.appId), workspace: forge === "tenant" ? "W-OTHER" : String(config[home]), from: by ?? ref.conversation.slice("D-".length), conversation: ref.conversation,
          group: forge === "group", message: ref.message, action: button, value: message?.value ?? "", reason, id: randomUUID() };
        const body = JSON.stringify(pressed), time = String(Date.now() - (forge === "old" ? 600_000 : 0));
        const headers: Record<string, string> = { "x-fake-time": time, "x-fake-signature": sign(forge === "signature" ? "another secret" : forge === "empty" ? "" : String(channel.secret.signing), time, body) };
        return { header: (name) => headers[name.toLowerCase()] ?? null, body: new TextEncoder().encode(body) };
      },
      push: async (request) => await line?.deliver(request) ?? false,
      disconnect: () => line?.lost(),
      greet: (yes) => { greets = yes; if (yes) line?.greeted(); },
      async recycle() { const old = line; old?.replaced(); await new Promise((done) => setTimeout(done, 20)); old?.lost(); },
    },
    close: async () => undefined,
  };
}
