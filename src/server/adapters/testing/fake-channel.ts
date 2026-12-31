import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { CardView } from "../../domain/card-view";
import type { Json, MessageRef, PersonalChannelKind } from "../../domain/channel-model";
import { InboundRefused, type ChannelAdapter, type ChatAdapter, type Failed, type Inbound, type Notice, type OpenChannel, type SignedRequest } from "../../application/ports/channels";
import { PLATFORM_TEXT, WAIT_MS, type AdapterHarness, type Button, type Fault } from "./channel-contract";

const LIMIT = 3000;
/** Like a chat app that draws short names as pictures. */
const EMOJI = /:(?!\d\d:)[a-z0-9_+'-]+:/;
const cut = (text: string) => text.length > LIMIT ? `${text.slice(0, LIMIT - 1)}…` : text;

interface Shown { ref: MessageRef; text: string; preview: string; buttons: Button[]; value: string }
type Answer = { status: number; retryAfterMs?: number; error?: "login" | "forbidden" | "no_person" | "bad_message" | "no_message" | "no_conversation"; words?: string };
/** Nothing left this process, or the answer never came. */
class Unanswered extends Error { constructor(readonly sent: boolean) { super("No answer."); } }

export interface FakeOptions {
  /** Who is on the platform: what one types, and the ID of the account. The conversation with somebody is `D-<ID>`. */
  people?: Readonly<Record<string, string>>;
  pace?: ChannelAdapter["pace"];
}
export type FakeChannel = AdapterHarness & { platform: Required<Omit<AdapterHarness["platform"], "disconnect">> & {
  /** The outbound connection breaks. */
  disconnect(): void } };

/**
 * A platform in memory, and an adapter for it, for tests of everything above the adapters. It passes the shared suite. Slack and Teams have
 * cards and presses; email has neither. Store `channel.config` and `channel.secret` to make a stored channel talk to it.
 */
export function fakeChannel(kind: PersonalChannelKind = "slack", { people = { "dana@example.com": "U-DANA" }, pace = { postMs: 0, updateMs: 0 } }: FakeOptions = {}): FakeChannel {
  const channel: OpenChannel = { id: randomUUID(), version: 1, origin: "https://taskbay.test", config: { appId: "A-FAKE", workspace: "W-FAKE" }, secret: { token: "token-of-the-fake", signing: "signing-secret-of-the-fake" } };
  const messages: Shown[] = [];
  let fault: { kind: Fault; left: number } | undefined, calls = 0, connection: { deliver(request: SignedRequest): Promise<boolean>; drop(): void } | undefined;

  // ---- the platform

  /** One request to the platform. `work` is what it does when it accepts. */
  async function call(open: OpenChannel, signal: AbortSignal, work: () => Answer): Promise<Answer> {
    calls++;
    const now = fault?.left ? fault.kind : undefined;
    if (fault && now) fault.left--;
    if (signal.aborted || now === "not-connected") throw new Unanswered(false);
    if (now === "silent") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Unanswered(true)), { once: true }));
    if (now === "login-refused" || open.secret.token !== channel.secret.token) return { status: 401, error: "login", words: PLATFORM_TEXT };
    if (now === "wait") return { status: 429, retryAfterMs: WAIT_MS, words: PLATFORM_TEXT };
    if (now === "server-error") return { status: 500, words: PLATFORM_TEXT };
    const errors: Partial<Record<Fault, Answer["error"]>> = { "posting-forbidden": "forbidden", "person-gone": "no_person", "message-refused": "bad_message", "message-gone": "no_message", "conversation-gone": "no_conversation" };
    if (now && errors[now]) return { status: 400, error: errors[now], words: PLATFORM_TEXT };
    const answer = work();
    if (now === "accepted-then-lost") throw new Unanswered(true);
    return answer;
  }
  const accept = (ref: MessageRef, content: Omit<Shown, "ref">, replace: boolean): Answer => {
    // The platform refuses what is too long, so an adapter that forgets to cut fails the suite.
    if (content.text.split("\n").some((line) => line.length > LIMIT) || content.preview.length > LIMIT) return { status: 400, error: "bad_message", words: PLATFORM_TEXT };
    const at = messages.findIndex(({ ref: known }) => known.message === ref.message);
    if (replace && at < 0) return { status: 400, error: "no_message", words: PLATFORM_TEXT };
    const shown = { ref, ...content, text: content.text.replace(new RegExp(EMOJI, "g"), "\u263A") };
    if (replace) messages[at] = shown; else messages.push(shown);
    return { status: 200 };
  };

  // ---- the adapter

  const FAILED: Readonly<Record<NonNullable<Answer["error"]>, Failed>> = { login: { kind: "broken", code: "login_refused", checkShows: true }, forbidden: { kind: "broken", code: "posting_forbidden", checkShows: false },
    no_person: { kind: "unreachable", code: "person_gone" }, bad_message: { kind: "refused", code: "message_refused" }, no_message: { kind: "refused", code: "message_gone" }, no_conversation: { kind: "moved" } };
  /** The answer of the platform in our own words, or null when it was fine. */
  async function ask(open: OpenChannel, signal: AbortSignal, work: () => Answer): Promise<Failed | null> {
    try {
      const answer = await call(open, signal, work);
      if (answer.status === 429) return { kind: "later", afterMs: answer.retryAfterMs ?? 1000 };
      if (answer.status >= 500) return { kind: "retry", code: "server_error", mayHaveArrived: true };
      return answer.error ? FAILED[answer.error] : null;
    } catch (error) { return { kind: "retry", code: error instanceof Unanswered && !error.sent ? "not_connected" : "no_answer", mayHaveArrived: !(error instanceof Unanswered) || error.sent }; }
  }
  const publish = async (open: OpenChannel, conversation: string, content: Omit<Shown, "ref">, signal: AbortSignal, existing?: MessageRef) => {
    const ref = existing ?? { conversation, message: `M-${randomUUID()}` }, failed = await ask(open, signal, () => accept(ref, content, Boolean(existing)));
    return failed ?? { kind: "sent" as const, message: kind === "email" ? null : ref };
  };
  const card = (view: CardView): Omit<Shown, "ref"> => ({ preview: cut([view.heading, view.agentName].filter(Boolean).join(", ")), value: `${view.clickKey}.${view.revision}`,
    text: [view.heading, cut(view.agentName), cut(view.title), ...view.facts.flatMap(([label, text]) => [label, cut(text)]), ...(view.note ? [view.note] : []), ...(view.decide ?? []).flatMap(([label, text]) => [label, text]), `(${view.edition})`].filter(Boolean).join("\n"),
    buttons: [...(view.decide ? ["approve", "reject"] as const : []), "open"] });
  const notice = (notices: readonly Notice[]): Omit<Shown, "ref"> => ({ preview: "Agent Taskbay", value: "", buttons: [...(notices.some(({ probe }) => probe) ? ["probe"] as const : []), "open"],
    text: notices.flatMap(({ title, detail, facts }) => [cut(title), ...(detail ? [cut(detail)] : []), ...facts.flatMap(([label, value]) => [label, cut(value)])]).join("\n") });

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
    const pressed = read(body), { appId, workspace } = open.config;
    if (!appId || !workspace || pressed.app !== appId || pressed.workspace !== workspace || pressed.group) return refuse(403);
    if (pressed.action !== "approve" && pressed.action !== "reject") return { kind: "ignored" };
    const [clickKey, revision] = pressed.value.split(".");
    return { kind: "click", delivery: pressed.id, externalId: pressed.from, clickKey: clickKey ?? "", revision: Number(revision), approve: pressed.action === "approve", reason: pressed.reason, message: { conversation: pressed.conversation, message: pressed.message } };
  };

  const chat: ChatAdapter = {
    shows: (text) => text.length <= LIMIT - 300 && !EMOJI.test(text),
    post: (open, address, view, signal) => publish(open, address.conversation, card(view), signal),
    update: (open, message, view, signal) => publish(open, message.conversation, card(view), signal, message),
    async receive(open, request, now) {
      const secret = open.secret.signing, time = request.header("x-fake-time") ?? "", given = Buffer.from(request.header("x-fake-signature") ?? "");
      if (typeof secret !== "string" || !secret) return refuse();
      const expected = Buffer.from(sign(secret, time, new TextDecoder().decode(request.body)));
      if (given.length !== expected.length || !timingSafeEqual(given, expected) || !(Math.abs(now.getTime() - Number(time)) <= 300_000)) return refuse();
      return inboundOf(open, request.body);
    },
    acknowledge: () => ({ status: 200, body: null }),
    async listen(open, on, signal) {
      const failed = await ask(open, signal, () => ({ status: 200 }));
      if (failed) return failed;
      return new Promise<Failed>((resolve) => {
        const end = (code: string) => { connection = undefined; void on.up(false).catch(() => undefined); resolve({ kind: "retry", code, mayHaveArrived: false }); };
        connection = { drop: () => end("disconnected"), deliver: async (request) => { try { await on.received(inboundOf(open, request.body)); return true; } catch { return false; } } };
        signal.addEventListener("abort", () => end("stopped"), { once: true });
        void on.up(true);
      });
    },
  };
  const adapter: ChannelAdapter = {
    kind, pace, noticesPerMessage: kind === "email" ? 20 : 1,
    async check(open, signal) { return await ask(open, signal, () => ({ status: 200 })) ?? { kind: "ok", config: { workspaceName: "Acme" } }; },
    async locate(open, who, signal) {
      const externalId = people[who] ?? Object.values(people).find((id) => id === who);
      const failed = await ask(open, signal, () => externalId ? { status: 200 } : { status: 400, error: "no_person", words: PLATFORM_TEXT });
      return failed ?? { kind: "located", externalId: externalId!, address: { conversation: `D-${externalId}` }, label: `Label of ${externalId}` };
    },
    notify: (open, address, notices, signal) => publish(open, address.conversation, notice(notices), signal),
    ...(kind === "email" ? {} : { chat }),
  };

  const [who, externalId] = Object.entries(people)[0]!;
  return {
    adapter, channel, who, address: { conversation: `D-${externalId}` }, altered: ["x".repeat(LIMIT), "delete :white_check_mark:"],
    platform: {
      fail: (next, times = 1) => { fault = { kind: next, left: times }; },
      messages: () => messages.map(({ ref, text, preview, buttons }) => ({ ref, text, preview, buttons: [...buttons] })),
      calls: () => calls,
      press(ref, button, { reason = "", by, forge } = {}) {
        const message = messages.find(({ ref: known }) => known.message === ref.message);
        const pressed: Pressed = { app: forge === "app" ? "A-OTHER" : String(channel.config.appId), workspace: forge === "tenant" ? "W-OTHER" : String(channel.config.workspace), from: by ?? ref.conversation.slice("D-".length), conversation: ref.conversation,
          group: forge === "group", message: ref.message, action: button, value: message?.value ?? "", reason, id: randomUUID() };
        const body = JSON.stringify(pressed), time = String(Date.now() - (forge === "old" ? 600_000 : 0));
        const headers: Record<string, string> = { "x-fake-time": time, "x-fake-signature": sign(forge === "signature" ? "another secret" : String(channel.secret.signing), time, body) };
        return { header: (name) => headers[name.toLowerCase()] ?? null, body: new TextEncoder().encode(body) };
      },
      push: async (request) => await connection?.deliver(request) ?? false,
      disconnect: () => connection?.drop(),
    },
    close: async () => undefined,
  };
}
