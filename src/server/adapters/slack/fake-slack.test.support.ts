import { createHmac, randomUUID } from "node:crypto";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { OpenChannel, SignedRequest } from "../../application/ports/channels";
import type { MessageRef } from "../../domain/channel-model";
import { PLATFORM_TEXT, WAIT_MS, type AdapterHarness, type Button, type Fault, type PressOptions } from "../testing/channel-contract";
import { slackAdapter } from "./adapter";

type Json = Record<string, unknown>;
interface TextObject { type: string; text: string; emoji?: boolean; verbatim?: boolean }
interface Element extends Json { type: string; action_id: string; text: TextObject; value?: string; url?: string; max_length?: number; multiline?: boolean }
interface Block extends Json { type: string; block_id?: string; text?: TextObject; fields?: TextObject[]; elements?: Array<Element & TextObject>; label?: TextObject; element?: Element }
interface Posted { ref: MessageRef; text: string; blocks: Block[] }

/** What Slack documents about messages, so a card that Slack would refuse fails here. Empty: nothing is wrong. */
export function problemsOf({ text, blocks }: Pick<Posted, "text" | "blocks">): string[] {
  const problems: string[] = [], must = (holds: boolean, what: string) => { if (!holds) problems.push(what); };
  const only = (value: object, names: string[], where: string) => must(Object.keys(value).every((name) => names.includes(name)), `${where}: a field that it does not have`);
  const written = (value: TextObject | undefined, max: number, where: string, types = ["plain_text"]) => {
    if (!value) { must(false, `${where}: no text`); return; }
    only(value, ["type", "text", value.type === "mrkdwn" ? "verbatim" : "emoji"], where);
    must(types.includes(value.type), `${where}: ${value.type}`); must(value.text.length >= 1 && value.text.length <= max, `${where}: ${value.text.length} of ${max} characters`);
  };
  const both = ["plain_text", "mrkdwn"], unique = (names: Array<string | undefined>, where: string) => { const given = names.filter((name) => name !== undefined); must(new Set(given).size === given.length && given.every((name) => name.length <= 255), `${where}: names`); };
  must(text.length >= 1 && text.length <= 4000, `text: ${text.length} characters`);
  must(Array.isArray(blocks) && blocks.length >= 1 && blocks.length <= 50, "blocks: 1 to 50");
  unique(blocks.map(({ block_id }) => block_id), "blocks");
  for (const block of blocks) switch (block.type) {
    case "header": only(block, ["type", "block_id", "text"], "header"); written(block.text, 150, "header"); break;
    case "section": only(block, ["type", "block_id", "text", "fields", "expand"], "section"); must(Boolean(block.text ?? block.fields), "section: empty");
      if (block.text) written(block.text, 3000, "section", both);
      if (block.fields) { must(block.fields.length >= 1 && block.fields.length <= 10, "section: 1 to 10 fields"); for (const field of block.fields) written(field, 2000, "field", both); }
      break;
    case "context": only(block, ["type", "block_id", "elements"], "context"); must(block.elements!.length >= 1 && block.elements!.length <= 10, "context: 1 to 10"); for (const element of block.elements!) written(element, 3000, "context", both); break;
    case "input": only(block, ["type", "block_id", "label", "element", "optional"], "input"); written(block.label, 2000, "label"); only(block.element!, ["type", "action_id", "multiline", "max_length"], "input element");
      must(block.element!.type === "plain_text_input" && block.element!.max_length! >= 1 && block.element!.max_length! <= 3000, "input element"); break;
    case "actions": only(block, ["type", "block_id", "elements"], "actions"); must(block.elements!.length >= 1 && block.elements!.length <= 25, "actions: 1 to 25"); unique(block.elements!.map(({ action_id }) => action_id), "actions");
      for (const element of block.elements!) { only(element, ["type", "action_id", "text", "value", "url", "style"], "button"); must(element.type === "button", "button"); written(element.text, 75, "button");
        must((element.value ?? "").length <= 2000 && (element.url ?? "").length <= 3000 && [undefined, "primary", "danger"].includes(element.style as string | undefined), "button"); }
      break;
    default: must(false, `a block of the type ${block.type}`);
  }
  return problems;
}

const unescaped = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** With formatting: what stands between `<` and `>` is a command, and a star makes it bold. */
const formatted = (text: string) => unescaped(text.replace(/<([^>]*)>/g, (_, inner: string) => inner.split("|").at(-1)!).replace(/\*([^*\n]+)\*/g, "$1"));
/** A plain text, as it is written. Nobody has seen whether Slack leaves the short name of a picture alone, so this one does not. */
const drawn = ({ type, text }: TextObject) => type === "mrkdwn" ? formatted(text) : text.replace(/:(?:100|(?=[\p{N}_+'-]*\p{L})[\p{L}\p{N}_+'-]+):/gu, "\u263A");
const BOLD = /^\*([^*\n]+)\*$/;
const textsOf = (block: Block): TextObject[] => block.type === "actions" ? [] : [block.text, ...block.fields ?? [], ...block.elements ?? [], block.label].filter((text) => text !== undefined);
const buttonsOf = (blocks: Block[]) => blocks.flatMap((block) => block.type === "actions" ? block.elements! : []);

const TOKEN = "xoxb-token-of-the-stand-in", SIGNING = "signing-secret-of-the-stand-in";
const TEAM = "T0ACME", APP = "A0TASKBAY";
const person = (id: string, over: Json = {}) => ({ id, team_id: TEAM, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, name: id.toLowerCase(), real_name: `Name of ${id}`, profile: { real_name: `Name of ${id}`, display_name: "" }, ...over });

export type FakeSlack = AdapterHarness & { /** Its address on this computer. */ origin: string; slack: {
  /** What Slack knows, for a test to change. */
  scopes: string[] | null; login: Json; bot: Json; users: Record<string, Json>; emails: Record<string, string>; retryAfter: string | null;
  /** Answers the next call with this, whatever it asks. */
  next(status: number, body: string): void;
  /** Every call as it came in. */
  requests: Array<{ method: string; verb: string; args: Record<string, string>; headers: IncomingMessage["headers"]; body: string }>;
  /** What was wrong with messages that this Slack refused. */
  problems: string[]; posted: Posted[];
  sign(payload: unknown, options?: { secret?: string; at?: number }): SignedRequest;
  payload(ref: MessageRef, action: string, options?: PressOptions): Json } };

/** Slack as far as Taskbay uses it, as a server on this computer, and the adapter that talks to it. */
export async function fakeSlack(): Promise<FakeSlack> {
  const posted: Posted[] = [], requests: FakeSlack["slack"]["requests"] = [], problems: string[] = [];
  let fault: { kind: Fault; left: number } | undefined, answer: { status: number; body: string } | undefined, calls = 0, count = 0;
  const now = () => 1_790_000_000 + ++count, stamp = () => `${now()}.000100`;
  const slack: FakeSlack["slack"] = {
    scopes: ["chat:write", "im:write", "users:read", "users:read.email"], login: { ok: true, url: "https://acme.slack.com/", team: "Acme", user: "approvals", team_id: TEAM, user_id: "U0BOT", bot_id: "B0BOT" }, bot: { id: "B0BOT", deleted: false, app_id: APP, user_id: "U0BOT" },
    users: { U0DANA: person("U0DANA", { profile: { real_name: "Dana Lee", display_name: "dana" } }), U0GUEST: person("U0GUEST", { is_restricted: true }) }, emails: { "dana@example.com": "U0DANA", "guest@example.com": "U0GUEST" }, retryAfter: String(WAIT_MS / 1000),
    requests, problems, posted, next: (status, body) => { answer = { status, body }; },
    sign(payload, { secret = SIGNING, at = Date.now() } = {}) {
      const body = new URLSearchParams({ payload: typeof payload === "string" ? payload : JSON.stringify(payload) }).toString(), time = String(Math.floor(at / 1000));
      const headers: Record<string, string> = { "x-slack-request-timestamp": time, "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${time}:${body}`).digest("hex")}`, "content-type": "application/x-www-form-urlencoded" };
      return { header: (name) => headers[name.toLowerCase()] ?? null, body: new TextEncoder().encode(body) };
    },
    payload(ref, action, { reason, by, forge } = {}) {
      const message = posted.find(({ ref: known }) => known.message === ref.message && known.conversation === ref.conversation)!, button = buttonsOf(message.blocks).find(({ action_id }) => action_id === action), team = forge === "tenant" ? "T0OTHER" : TEAM, channel = forge === "group" ? "C0EVERYBODY" : ref.conversation;
      // As in the documentation, with the fields that Taskbay does not use.
      return { type: "block_actions", team: { id: team, domain: "acme" }, user: { id: by ?? `U${ref.conversation.slice(1)}`, username: "dana", team_id: team }, api_app_id: forge === "app" ? "A0OTHER" : APP, token: "deprecated", container: { type: "message", message_ts: ref.message, channel_id: channel, is_ephemeral: false },
        trigger_id: "111.222.abcdef", enterprise: null, is_enterprise_install: false, channel: { id: channel, name: "directmessage" }, message: { type: "message", ts: ref.message, text: message.text }, response_url: "https://hooks.slack.com/actions/T0ACME/1/abc",
        state: { values: Object.fromEntries(message.blocks.filter(({ type }) => type === "input").map(({ block_id, element }) => [block_id, { [element!.action_id]: { type: element!.type, value: reason ?? null } }])) },
        actions: [{ type: "button", action_id: action, block_id: "b", text: button?.text ?? { type: "plain_text", text: "?" }, ...(button?.value ? { value: button.value } : {}), action_ts: stamp() }] };
    },
  };

  /** What Slack does with a call that it accepts. */
  function work(method: string, args: Record<string, string>): Json {
    const user = (id: string | undefined, error: string) => { const found = id === undefined ? undefined : slack.users[id]; return found ? { ok: true, user: found } : { ok: false, error }; };
    switch (method) {
      case "auth.test": return slack.login;
      case "bots.info": return args.bot === slack.bot.id ? { ok: true, bot: slack.bot } : { ok: false, error: "bot_not_found" };
      case "users.lookupByEmail": return user(slack.emails[args.email ?? ""], "users_not_found");
      case "users.info": return user(args.user, "user_not_found");
      case "conversations.open": return slack.users[args.users ?? ""] ? { ok: true, channel: { id: `D${args.users!.slice(1)}` } } : { ok: false, error: "user_not_found" };
      case "chat.postMessage": case "chat.update": {
        const message = { text: args.text ?? "", blocks: JSON.parse(args.blocks ?? "[]") as Block[] }, wrong = problemsOf(message), change = method === "chat.update";
        if (wrong.length) { problems.push(...wrong); return { ok: false, error: "invalid_blocks" }; }
        const ref = { conversation: args.channel!, message: change ? args.ts! : stamp() }, at = posted.findIndex(({ ref: known }) => known.message === ref.message && known.conversation === ref.conversation);
        if (change && at < 0) return { ok: false, error: "message_not_found" };
        if (change) posted[at] = { ref, ...message }; else posted.push({ ref, ...message });
        return { ok: true, channel: ref.conversation, ts: ref.message, message };
      }
      default: return { ok: false, error: "unknown_method" };
    }
  }

  const ERRORS: Partial<Record<Fault, string>> = { "login-refused": "invalid_auth", "posting-forbidden": "restricted_action", "person-gone": "user_disabled", "message-refused": "invalid_blocks", "message-gone": "message_not_found", "conversation-gone": "channel_not_found" };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => {
      calls++;
      const method = request.url!.replace("/api/", ""), body = Buffer.concat(chunks).toString(), args = Object.fromEntries(new URLSearchParams(body)), posts = method.startsWith("chat.");
      requests.push({ method, verb: request.method!, args, headers: request.headers, body });
      const about = args.channel ?? args.email ?? args.user ?? args.users ?? "";
      const say = (status: number, said: Json | string) => {
        // Beside the name of an error Slack explains it, and repeats what the call was about.
        const text = typeof said === "string" ? said : JSON.stringify(said.ok === false ? { ...said, response_metadata: { messages: [`[ERROR] ${PLATFORM_TEXT} ${about}`] } } : said);
        response.writeHead(status, { "content-type": "application/json; charset=utf-8", ...(slack.scopes ? { "x-oauth-scopes": slack.scopes.join(",") } : {}), ...(status === 429 && slack.retryAfter !== null ? { "retry-after": slack.retryAfter } : {}) }).end(text);
      };
      if (answer) { const { status, body: said } = answer; answer = undefined; return say(status, said); }
      const kind = fault?.left && (posts || fault.kind !== "posting-forbidden") ? fault.kind : undefined;
      if (fault && kind) fault.left--;
      if (kind === "silent") return;
      if (kind === "wait") return say(429, { ok: false, error: "ratelimited" });
      if (kind === "server-error") return say(500, `${PLATFORM_TEXT} ${about}`);
      // Whoever left is still known, with a mark.
      if (kind === "person-gone" && method.startsWith("users.")) return say(200, { ok: true, user: person("U0DANA", { deleted: true }) });
      if (request.headers.authorization !== `Bearer ${TOKEN}`) return say(200, { ok: false, error: "invalid_auth" });
      if (kind && ERRORS[kind]) return say(200, { ok: false, error: ERRORS[kind] });
      const said = work(method, args);
      if (kind === "accepted-then-lost") { request.socket.destroy(); return; }
      say(200, said);
    });
  });
  const listen = (port: number) => new Promise<void>((resolve) => { server.listen(port, "127.0.0.1", resolve); });
  await listen(0);
  const { port } = server.address() as AddressInfo, origin = `http://127.0.0.1:${port}`;
  // While nobody can connect the server is really gone. A connection that was refused counts, and the server is back after the last of them.
  const refused = (message: unknown) => { if (String((message as { connectParams: { port: unknown } }).connectParams.port) !== String(port)) return; calls++; if (fault?.kind === "not-connected" && --fault.left === 0) void listen(port); };
  subscribe("undici:client:connectError", refused);

  const channel: OpenChannel = { id: randomUUID(), version: 1, origin: "https://taskbay.test", config: { receive: "address", teamId: TEAM, teamName: "Acme", appId: APP, botUserId: "U0BOT", extraScopes: [] }, secret: { botToken: TOKEN, signingSecret: SIGNING } };
  return {
    adapter: slackAdapter(origin), channel, slack, origin, typed: { receive: "address" }, address: { conversation: "D0DANA" }, who: "dana@example.com",
    altered: ["x".repeat(3000), "delete :white_check_mark:", "see :100: points", "R&amp;D", "&#60;b&#62;", "a :はい: b"],
    workspace: "teamId", strangers: [["nobody@example.com", "nobody_found"], ["U0NOBODY", "nobody_found"], ["guest@example.com", "not_a_member"]], asksPlatform: true, namesWait: true, elsewhere: null, nameShown: (name) => name,
    platform: {
      fail(next, times = 1) { if (!server.listening) void listen(port); fault = { kind: next, left: times }; if (next === "not-connected") server.close(); },
      messages: () => posted.map(({ ref, text, blocks }) => ({ ref, preview: formatted(text), text: blocks.flatMap(textsOf).map(drawn).join("\n"), labels: blocks.flatMap(textsOf).flatMap(({ type, text }) => (type === "mrkdwn" && BOLD.exec(text)?.[1]) || []),
        buttons: buttonsOf(blocks).map(({ action_id }) => action_id as Button), sent: JSON.stringify({ text, blocks }) })),
      press(ref, button, options = {}) {
        const payload = slack.payload(ref, button === "unknown" ? "another-app.button" : button, options);
        return slack.sign(payload, { ...(options.forge === "signature" ? { secret: "the secret of somebody else" } : options.forge === "empty" ? { secret: "" } : {}), ...(options.forge === "old" ? { at: Date.now() - 600_000 } : {}) });
      },
      calls: () => calls,
    },
    close: async () => { unsubscribe("undici:client:connectError", refused); server.closeAllConnections(); if (server.listening) await new Promise((resolve) => server.close(resolve)); },
  };
}
