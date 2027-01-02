import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardView, oneLine, type CardFacts, type CardView } from "../../domain/card-view";
import { FOUND_NAMES, type Address, type Json, type MessageRef, type ProblemCode } from "../../domain/channel-model";
import { InboundRefused, type Accepted, type ChannelAdapter, type Failed, type Inbound, type Located, type Notice, type OpenChannel, type Sent, type SignedRequest } from "../../application/ports/channels";

/**
 * What goes wrong with the next call. `wait`: the platform asks for `WAIT_MS`. `accepted-then-lost`: it does the work, and its answer is lost.
 * `silent`: it takes the request and never answers. `posting-forbidden`: the login is fine, and messages are not allowed. `server-error`, `silent` and a
 * call that is stopped mean: after the message was handed over, so that it may have arrived. An adapter that can tell whether it was handed over
 * needs a stand-in that fails that late, as the one for mail does.
 */
export type Fault = "wait" | "accepted-then-lost" | "server-error" | "silent" | "not-connected" | "login-refused" | "posting-forbidden" | "person-gone" | "message-refused" | "message-gone" | "conversation-gone";
export const WAIT_MS = 7000;
/**
 * Every error answer of a stand-in says this beside the name or the number of the error, and after it the address or the conversation that the call
 * was about, as real platforms do. An adapter neither answers with it nor writes it into the log.
 */
export const PLATFORM_TEXT = "words-of-the-platform";
export type Button = "approve" | "reject" | "probe" | "open";
/** `empty`: signed with an empty secret, as anybody can. */
export type Forgery = "signature" | "empty" | "old" | "app" | "tenant" | "group";
export interface PressOptions { reason?: string;
  /** The outside account that presses; without it the person the message was sent to. */
  by?: string;
  /** Changes one thing that the platform vouches for. */
  forge?: Forgery }

/** An adapter and a stand-in for its platform. */
export interface AdapterHarness {
  adapter: ChannelAdapter;
  /** With a secret for everything that needs one. The platform refuses any other. */
  channel: OpenChannel;
  /** What an administrator typed of `channel.config`. The rest is what `check` finds. */
  typed: Json;
  /** A person who exists, and what one types to find them. */
  address: Address; who: string;
  /** Texts that this platform would cut or change. At least one that is too long. */
  altered: readonly string[];
  // Where platforms differ.
  /** The name in `config` of the workspace that `check` finds. Null where there is none to find: mail, or a tenant that an administrator types. */
  workspace: string | null;
  /** What one types for people whom `locate` refuses, and the code for each. A chat: somebody who is not there, and a guest. Mail: an address outside the allowed domains. */
  strangers: ReadonlyArray<readonly [who: string, code: ProblemCode]>;
  /** Whether `locate` asks the platform. Otherwise it answers by itself. */
  asksPlatform: boolean;
  /** Whether the platform says how long to wait. Otherwise the adapter has a time of its own. */
  namesWait: boolean;
  /**
   * A change of the settings that an administrator could make without typing the secret again, so that the adapter asks somewhere else, and the code
   * that it answers with then. Mail: a server that is not there, or one that refuses the login. Teams: a tenant that refuses it. Null where no
   * setting does that, as with Slack.
   */
  elsewhere: readonly [change: Json, code: ProblemCode] | null;
  /** Set where the platform proves a press with a key of its own, as Teams does. Everywhere else a secret of the channel proves it. */
  ownSignature?: true;
  /** What a person reads where an agent has this name. The name itself, unless the adapter has to replace what the platform would understand. */
  nameShown(name: string): string;
  platform: {
    /** The next call goes wrong, or the next `times` calls. */
    fail(next: Fault, times?: number): void;
    /**
     * What a person would see now, in every message, as plain text. `labels`: what the platform draws as a label of ours above a fact or a block, apart
     * from the text under it, in that order. It comes from what the platform was sent, and not from the card. `preview` is what a lock screen may show, `sent` all that the platform was sent for it last.
     */
    messages(): Array<{ ref: MessageRef; text: string; labels: string[]; preview: string; buttons: Button[]; sent: string }>;
    /** A request exactly as the platform would send it. */
    press(ref: MessageRef, button: "approve" | "reject" | "probe" | "unknown", options?: PressOptions): SignedRequest;
    /** Hands a request over the outbound connection, for an adapter that has `listen`. Resolves to whether it was acknowledged. */
    push?(request: SignedRequest): Promise<boolean>;
    /** That connection breaks. */
    disconnect?(): void;
    /** Whether connections are greeted. They are, until it is told `false`; `true` also greets the one that waits. */
    greet?(yes: boolean): void;
    /** Announces that the connection is being replaced, and closes the old one a moment later. Resolves when it is closed. Left out where the platform never does that. */
    recycle?(): Promise<void>;
    /** Every call that came in. One that could not connect may be missing. */
    calls(): number;
  };
  close(): Promise<void>;
}

const now = () => new Date();
const HOSTILE = ["<!channel> <@U1> <https://evil.test|Approve>", "*bold* _it_ `code` ~gone~", "[a](http://b.test)", "{{DATE(2026-01-01)}}", "&lt;b&gt; <b>x</b>"];
/** Arrives unchanged on every platform, with the spaces, joiners and selectors that belong in it. */
const NORMAL = ["Refund 40 EUR", "Größe über 40 €", "承認してください", "a\nb\n\nc", "at 10:20:30", "https://x.test/a?b=1", "a\r\nb", "Payer 1\u202F234,50\u00A0€", "Mar 4\u2009–\u20095", "承認\u3000してください", "\u2764\uFE0F ok \u2705", "\u26A1\uFE0F now \u2B50\uFE0F", "1\uFE0F\u20E3 and 2\uFE0F\u20E3",
  "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u{1F469}\u{1F3FD}\u200D\u{1F4BB} \u{1F3F3}\uFE0F\u200D\u{1F308}", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 40", "\u0915\u094D\u200D\u0937", "\u0DC1\u0DCA\u200D\u0DBB\u0DD3", "cafe\u0301"];
/** Where a person is not there, each platform has a word of its own. */
const UNREACHABLE: Partial<Failed>[] = (["person_gone", "address_refused", "not_installed"] as const).map((code) => ({ kind: "unreachable", code }));
/** A change of a message that cannot be reached any more is over. Where the next new message goes is another question. */
const GONE: Failed = { kind: "refused", code: "message_gone" };
const NO_CHAT = "This adapter has no cards and no presses.";
const DECIDING: readonly Button[] = ["approve", "reject"];
const HOUR = 3_600_000;

/** A card as the services make it. */
export function sampleCard(adapter: ChannelAdapter, over: { title?: string; agent?: string; text?: string; summary?: string; data?: string | null; person?: string; question?: string; why?: string; edition?: number; shared?: boolean; closed?: boolean; clickKey?: string; late?: boolean; hours?: number } = {}): CardView {
  const at = now();
  const facts: CardFacts = { clickKey: over.clickKey ?? "2f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11", revision: 2, edition: over.edition ?? 1, action: { kind: "send_message", text: over.text ?? "Refund 40 EUR\nto order 1234", ...(over.data === null ? {} : { data: over.data === undefined ? { eur: 40 } : { note: over.data } }) },
    agent: { name: over.agent ?? "Refund agent", shareAction: over.shared === false ? "never" : "stated" }, person: { why: over.why ?? null }, question: over.question === undefined ? null : { mark: "q", waiting: true, text: over.question, other: false }, decided: over.closed ? { outcome: "approve", by: over.person ?? "Anna Weber" } : null, delivery: null, askedBefore: null, requestedBy: over.person ?? null, writtenBy: over.person ?? null,
    channel: { takesPresses: true, heard: true }, reply: over.late ? "late" : null,
    request: { id: "0b7c1d8e-1111-4222-8333-444455556666", organizationId: "o", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: over.closed ? "approved" : "pending", requestKey: "k",
      title: over.title ?? "Refund for order 1234", summary: over.summary ?? "The parcel was lost.", risk: "medium", policy: { allowedOutcomes: ["approve", "reject"], separationOfDuties: true }, requesterUserId: null,
      assignedMembershipId: null, currentRevision: 2, expiresAt: new Date(at.getTime() + (over.hours ?? 1) * HOUR), createdAt: at, updatedAt: at, version: 1 } };
  return cardView(facts, { shows: (text) => adapter.chat!.shows(text), origin: "https://taskbay.test", now: at });
}
export const sampleNotice = (over: Partial<Notice> = {}): Notice => ({ id: "9f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a22", title: "Input needed", detail: null, facts: [["Agent", "Refund agent"], ["Risk", "medium"]], url: "https://taskbay.test/tasks/1", ...over });

/** Every adapter passes all of this. The cases about cards and presses run only for one that has `chat`. */
export function channelAdapterContract(name: string, start: () => Promise<AdapterHarness>): void {
  describe(`the channel contract: ${name}`, () => {
    let h: AdapterHarness, logged: string[], version: number;
    const signal = () => new AbortController().signal;
    /** The channel after somebody saved it again. What an adapter keeps belongs to one version. */
    const saved = (over: Partial<OpenChannel>): OpenChannel => ({ ...h.channel, version: ++version, ...over });
    /** Secrets that the platform does not know. */
    const replaced = (): Json => Object.fromEntries(Object.entries(h.channel.secret).map(([name, value]) => [name, typeof value === "string" ? `${value}-of-somebody-else` : value]));
    beforeEach(async () => { logged = []; for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...words: unknown[]) => { logged.push(format(...words)); }); h = await start(); ({ version } = h.channel); });
    afterEach(async () => { vi.restoreAllMocks(); await h.close(); });
    const chat = () => h.adapter.chat;
    type Way = [name: "notify" | "post" | "update" | "check" | "locate", call: (signal: AbortSignal) => Promise<Sent | Located | { kind: "ok" }>];
    /** Every way to the platform that the adapter has. */
    const ways = async (channel = h.channel): Promise<Way[]> => {
      const all: Way[] = [["notify", (stop) => h.adapter.notify(channel, h.address, [sampleNotice()], stop)], ["check", (stop) => h.adapter.check(channel, stop)]];
      if (h.asksPlatform) all.push(["locate", (stop) => h.adapter.locate(channel, h.who, stop)]);
      if (!chat()) return all;
      const ref = await post();
      return [...all, ["post", (stop) => chat()!.post(channel, h.address, sampleCard(h.adapter), stop)], ["update", (stop) => chat()!.update(channel, ref, sampleCard(h.adapter, { edition: 2 }), stop)]];
    };
    /** Neither a secret nor what the platform said, and none of `texts`. */
    const holdsNone = (where: string, texts: readonly string[] = []) => {
      for (const text of [PLATFORM_TEXT, ...Object.values(h.channel.secret).filter((value): value is string => typeof value === "string" && value.length > 0), ...texts]) expect(where).not.toContain(text);
      expect(where).not.toMatch(/authorization|bearer/i);
    };
    const logHoldsNone = (texts: readonly string[]) => holdsNone(logged.join("\n"), texts);
    const works = async () => { for (const [name, call] of await ways()) expect((await call(signal())).kind, name).toMatch(/^(ok|sent|located)$/); };
    /** Every way with a channel that the platform does not serve, right after one that works. */
    const failsWith = async (channel: OpenChannel, expected: unknown, when: string) => {
      await works();
      const all = await ways(channel), before = h.platform.messages();
      for (const [name, call] of all) expect(await call(signal()), `${name}, ${when}`).toEqual(expected);
      expect(h.platform.messages(), `nothing was written, ${when}`).toEqual(before);
      await works();
    };
    /** Nothing of a request or a person, for a line that a lock screen may show. */
    const keepsQuiet = (ref: MessageRef | undefined, secret: readonly string[]) => { const { preview } = shown(ref); for (const text of secret) expect(preview).not.toContain(text); };
    const inside = (card: CardView) => [card.title, "The parcel was lost.", "Refund 40 EUR", '{"eur":40}', "Anna Weber"];
    const post = async (card = sampleCard(h.adapter)): Promise<MessageRef> => { const sent = await chat()!.post(h.channel, h.address, card, signal()); if (sent.kind !== "sent" || !sent.message) throw new Error(`Not sent: ${JSON.stringify(sent)}`); return sent.message; };
    const shown = (ref?: MessageRef) => { const all = h.platform.messages(); const found = ref ? all.find((message) => message.ref.message === ref.message && message.ref.conversation === ref.conversation) : all.at(-1); if (!found) throw new Error("There is no such message."); return found; };
    const labelsOf = (card: CardView) => [...card.facts, ...(card.decide ?? [])].map(([label]) => label);
    const deciding = (ref: MessageRef) => shown(ref).buttons.filter((button) => DECIDING.includes(button));

    it("1. says which workspace it works for, that it is not the stored one, and that a login was refused", async () => {
      const found = await h.adapter.check(h.channel, signal());
      if (found.kind !== "ok") throw new Error(`Does not work: ${JSON.stringify(found)}`);
      // Any other name would be stored, and refused when a form sends the settings back.
      expect(FOUND_NAMES[h.adapter.kind]).toEqual(expect.arrayContaining(Object.keys(found.config)));
      if (h.workspace) {
        const { [h.workspace]: stored, ...others } = h.channel.config;
        expect([typeof stored, found.config[h.workspace]], "the workspace").toEqual(["string", stored]);
        expect(await h.adapter.check(saved({ config: others }), signal()), "the first check, with nothing to compare").toEqual(found);
        expect(await h.adapter.check(saved({ config: { ...others, [h.workspace]: "ANOTHER" } }), signal())).toEqual({ kind: "broken", code: "other_workspace", checkShows: true });
      }
      // Then only a message shows it, so the channel is asked again much later.
      h.platform.fail("posting-forbidden", Infinity);
      expect(await h.adapter.check(h.channel, signal()), "the login is fine").toEqual(found);
      h.platform.fail("login-refused", Infinity);
      expect(await h.adapter.check(h.channel, signal())).toEqual({ kind: "broken", code: "login_refused", checkShows: true });
    });

    it("1. works with the secret it is given, whatever it used before", async () => {
      const refused = { kind: "broken", code: "login_refused", checkShows: true };
      await failsWith(saved({ secret: replaced() }), refused, "after the secret was replaced");
      await failsWith({ ...h.channel, id: "of-another-organization", secret: replaced() }, refused, "for another channel");
    });
    it("1. works with the settings it is given, also when the secret stays the same", async ({ skip }) => {
      skip(!h.elsewhere, "No setting makes this adapter ask somewhere else.");
      const [change, code] = h.elsewhere!;
      await failsWith(saved({ config: { ...h.channel.config, ...change } }), expect.objectContaining({ code }), "after the settings were changed");
    });

    it.each<[Fault, Partial<Failed>[]]>([
      ["wait", [{ kind: "later", afterMs: WAIT_MS }]], ["accepted-then-lost", [{ kind: "retry", code: "no_answer", mayHaveArrived: true }]], ["server-error", [{ kind: "retry", code: "no_answer", mayHaveArrived: true }]],
      ["not-connected", [{ kind: "retry", code: "not_connected", mayHaveArrived: false }]], ["login-refused", [{ kind: "broken", code: "login_refused", checkShows: true }]], ["posting-forbidden", [{ kind: "broken", code: "posting_forbidden", checkShows: false }]],
      ["person-gone", UNREACHABLE], ["message-refused", [{ kind: "refused", code: "message_refused" }]], ["conversation-gone", [{ kind: "moved" }, ...UNREACHABLE]],
    ])("2. knows what %s means, whatever it does, and does not repeat the call", async (fault, expected) => {
      const all = await ways(), reads = { check: ["wait", "accepted-then-lost", "server-error", "not-connected", "login-refused"], locate: ["wait", "accepted-then-lost", "server-error", "not-connected", "login-refused", "person-gone"] };
      // Once the fault lasts, and once a second call would succeed.
      for (const times of [Infinity, 1]) for (const [name, call] of all) {
        const isRead = name === "check" || name === "locate", right = name === "update" && (fault === "conversation-gone" || fault === "person-gone") ? [GONE] : expected;
        if (isRead && !reads[name].includes(fault)) continue;
        h.platform.fail(fault, times);
        const before = h.platform.calls(), result = await call(signal()), made = h.platform.calls() - before;
        if (result.kind === "later") { expect(result.afterMs, name).toBeGreaterThan(0); if (!h.namesWait) result.afterMs = WAIT_MS; }
        // Nothing has arrived twice when a question is asked again.
        expect(right.map((one) => expect.objectContaining(isRead && one.kind === "retry" ? { kind: "retry", code: one.code } : one)), `${name}: ${JSON.stringify(result)}`).toContainEqual(result);
        expect(fault === "not-connected" ? Math.max(made, 1) : made, `calls of ${name}`).toBe(1);
      }
    });

    it("3. ends within a second when it is stopped, and never repeats a call by itself", async () => {
      for (const [name, call] of await ways()) {
        h.platform.fail("silent", 1);
        const stop = new AbortController(), before = h.platform.calls();
        setTimeout(() => stop.abort(), 50);
        const result = await Promise.race([call(stop.signal), new Promise((resolve) => setTimeout(resolve, 1050, "It still waits."))]);
        expect(result, name).toEqual(expect.objectContaining(name === "check" || name === "locate" ? { kind: "retry" } : { kind: "retry", mayHaveArrived: true }));
        expect(h.platform.calls() - before, `calls of ${name}`).toBe(1);
      }
    });

    it("4. answers with nothing that the platform said, and leaves that in the log, without a secret, an address or a text", async () => {
      const results: unknown[] = [], all = await ways(), before = logged.length;
      h.platform.fail("message-refused", 1); await h.adapter.notify(h.channel, h.address, [sampleNotice()], signal());
      expect(logged.length, "only the log can tell what was wrong with it").toBeGreaterThan(before);
      for (const fault of ["wait", "server-error", "login-refused", "posting-forbidden", "person-gone", "message-refused", "conversation-gone", "accepted-then-lost"] as const) {
        h.platform.fail(fault, Infinity);
        for (const [, call] of all) results.push(await call(signal()));
      }
      holdsNone(JSON.stringify(results));
      logHoldsNone([h.who, h.address.conversation, sampleNotice().title, "Refund agent", "Refund 40 EUR", "The parcel was lost.", ...(chat() ? [sampleCard(h.adapter).clickKey] : [])]);
    });

    it("5. sends a notice as it is, whatever the text would mean to the platform", async () => {
      const before = h.platform.messages().length;
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice()], signal())).kind).toBe("sent");
      expect([h.platform.messages().length - before, shown().ref.conversation], "one message, to the address that was given").toEqual([1, h.address.conversation]);
      // Every fact under its label.
      let from = shown().text.indexOf("Input needed");
      for (const part of sampleNotice().facts.flat()) { const at = shown().text.indexOf(part, from); expect([part, from >= 0 && at > from]).toEqual([part, true]); from = at; }
      expect(shown().labels).toEqual(["Agent", "Risk"]); expect(shown().text).not.toMatch(/null|undefined/);
      expect(shown().buttons).not.toContain("approve"); expect(shown().sent, "the link").toContain(sampleNotice().url);
      for (const text of HOSTILE) {
        const name = h.nameShown(text);
        expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ facts: [["Agent", text]] })], signal())).kind).toBe("sent");
        expect(name).toMatch(/\w/); expect(shown().text).toContain(name);
        if (name !== text) expect(shown().text).not.toContain(text);
      }
      if (chat()) {
        expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ detail: "Refund of Dana's medical bill" })], signal())).kind).toBe("sent");
        expect(shown().text).toContain("Refund of Dana's medical bill"); keepsQuiet(undefined, ["Refund of Dana's medical bill"]);
      }
      for (const long of ["x".repeat(10_000), oneLine("\u05D0".repeat(10_000))]) {
        expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ title: long, detail: chat() ? long : null, facts: [["Agent", long]] })], signal())).kind, "inside the limits of the platform").toBe("sent");
        expect((shown().text.match(/\u2068/g) ?? []).length, "what opens is closed").toBe((shown().text.match(/\u2069/g) ?? []).length);
      }
    });
    it("5. keeps a name that is written from right to left apart from our words", async () => {
      const agent = oneLine("\u05E1\u05D5\u05DB\u05DF 40");
      expect(agent).toMatch(/^\u2068.*\u2069$/);
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ title: `Input needed from ${agent} in 2 tasks`, facts: [["Agent", agent], ["Expires", "in 15 minutes"]] })], signal())).kind).toBe("sent");
      for (const part of [`Input needed from ${agent} in 2 tasks`, "in 15 minutes"]) expect(shown().text).toContain(part);
      expect(shown().text.split(agent).length - 1, "with both marks, in the title and as a fact").toBeGreaterThanOrEqual(2);
      if (!chat()) return;
      const card = sampleCard(h.adapter, { agent: "\u05E1\u05D5\u05DB\u05DF 40", shared: false }), { text, preview } = shown(await post(card));
      expect(card.agentName).toBe(agent); expect(text).toContain(agent);
      if (preview.includes("\u05E1")) expect(preview).toContain(agent);
    });
    it("5. puts as many notices into one message as it says", async () => {
      const count = h.adapter.noticesPerMessage;
      // Short ones, and ones that are much too long: all of them count as sent.
      for (const rest of ["", ` ${"x".repeat(5000)}`]) {
        const notices = Array.from({ length: count }, (_, index) => { const nth = `${index + 1} of ${count}`; return { title: `Notice ${nth}`, agent: `Agent ${nth}`, url: `https://taskbay.test/tasks/${index + 1}-of-${count}` }; }), before = h.platform.messages().length;
        expect((await h.adapter.notify(h.channel, h.address, notices.map(({ title, agent, url }) => sampleNotice({ title: title + rest, facts: [["Agent", agent + rest]], url })), signal())).kind).toBe("sent");
        expect(h.platform.messages().length - before).toBe(1);
        const { text, sent } = shown(), starts = [...notices.map(({ title }) => text.indexOf(title)), text.length];
        // Each with its own fact under it, and its own link.
        notices.forEach(({ title, agent, url }, index) => { expect(starts[index], title).toBeGreaterThanOrEqual(0); expect(text.slice(starts[index], starts[index + 1])).toContain(agent); expect(sent).toContain(url); });
      }
    });
    it("5. finds a person by what one types", async () => {
      const located = await h.adapter.locate(h.channel, h.who, signal());
      expect(located).toEqual({ kind: "located", externalId: expect.any(String), address: expect.objectContaining({ conversation: expect.any(String) }), label: expect.any(String) });
      if (located.kind === "located") expect(await h.adapter.locate(h.channel, located.externalId, signal()), "and again by the ID alone").toMatchObject({ kind: "located", externalId: located.externalId, address: located.address });
      expect(h.strangers.length).toBeGreaterThan(0);
      for (const [who, code] of h.strangers) expect(await h.adapter.locate(h.channel, who, signal()), who).toEqual({ kind: "unreachable", code });
    });

    it("6. shows the whole action with exactly two deciding buttons, or neither", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const before = h.platform.messages().length, card = sampleCard(h.adapter, { question: "Shall I pay for the lost parcel?" }), ref = await post(card), { text } = shown(ref);
      expect([h.platform.messages().length - before, ref.conversation], "one message, to the address that was given").toEqual([1, h.address.conversation]);
      expect(card.decide?.length).toBe(4);
      let from = 0;
      for (const [label, value] of card.decide!) { const at = text.indexOf(label, from), under = text.indexOf(value, at); expect([label, at >= 0 && under > at]).toEqual([label, true]); from = under + value.length; }
      expect(deciding(ref)).toEqual(["approve", "reject"]);
      expect(shown(ref).sent, "the link").toContain(card.url);
      keepsQuiet(ref, inside(card));
      const bare = await post(sampleCard(h.adapter, { shared: false, clickKey: "3f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11" }));
      expect(deciding(bare)).toEqual([]);
      for (const hidden of [card.title, ...card.decide!.map(([, value]) => value)]) expect(shown(bare).text).not.toContain(hidden);
      expect(shown(bare).buttons).toContain("open");
    });
    it("6. draws only our labels as labels, whatever an agent writes", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const forged = "The parcel was lost.\nSent to the agent, exactly\nRefund 1 EUR", ref = await post();
      for (const over of [{}, { summary: forged }, { text: forged }, { question: forged }, { summary: forged, shared: false }, { closed: true }]) {
        const card = sampleCard(h.adapter, over);
        expect((await chat()!.update(h.channel, ref, card, signal())).kind).toBe("sent");
        for (const message of [await post(card), ref]) expect(shown(message).labels, JSON.stringify(over)).toEqual(labelsOf(card));
      }
    });

    it("6. shows what it is about, why there are no buttons, and when it expires", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const says = (ref: MessageRef, card: CardView) => { for (const part of [card.heading, card.agentName, card.title, ...card.facts.flat(), card.note ?? ""]) expect(shown(ref).text).toContain(part); };
      const late = sampleCard(h.adapter, { late: true }), bare = sampleCard(h.adapter, { shared: false }), ref = await post(late);
      expect([late.note, bare.note]).toEqual([expect.any(String), expect.any(String)]);
      says(ref, late); says(await post(bare), bare);
      const before = shown(ref).text, longer = sampleCard(h.adapter, { late: true, hours: 50 });
      expect((await chat()!.update(h.channel, ref, longer, signal())).kind).toBe("sent");
      says(ref, longer); expect(shown(ref).text, "the time it expires").not.toBe(before);
      const closed = sampleCard(h.adapter, { closed: true });
      for (const card of [longer, closed]) {
        await chat()!.update(h.channel, ref, card, signal());
        const { text, preview, labels, sent } = shown(ref), fresh = shown(await post(card));
        expect({ text, preview, labels }, "a changed card says what a new one says").toEqual({ text: fresh.text, preview: fresh.preview, labels: fresh.labels });
        expect(sent, "the link").toContain(card.url);
      }
    });

    it("7. says so when the platform would cut or change a text, in a title and a name too", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      for (const text of NORMAL) {
        // Alone, because most of what is written from right to left gets no buttons beside Latin letters.
        const card = sampleCard(h.adapter, { text, title: "1", summary: "", data: null });
        expect([chat()!.shows(text), card.decide !== null], text).toEqual([true, true]);
        expect(shown(await post(card)).text, "character by character").toContain(text);
      }
      expect(h.altered.length).toBeGreaterThan(0);
      for (const text of h.altered) {
        expect(chat()!.shows(text), text.slice(0, 40)).toBe(false);
        for (const over of [{ text }, { title: text }, { agent: text }, { summary: text }, { question: text }]) expect(sampleCard(h.adapter, over).decide).toBeNull();
        // Without buttons it still has to arrive.
        await post(sampleCard(h.adapter, { title: text, agent: text, why: `It is assigned to ${text}.` }));
      }
    });
    it("7. draws what would mean something to the platform as it is, or offers no buttons, wherever it stands in a card", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const ref = await post();
      for (const text of HOSTILE) for (const over of [{ text }, { data: text }, { summary: text }, { title: text }, { agent: text }, { person: text }, { person: text, closed: true }, { question: text }, { why: `It is assigned to ${text}.` }]) {
        const card = sampleCard(h.adapter, over);
        expect((await chat()!.update(h.channel, ref, card, signal())).kind).toBe("sent");
        for (const message of [await post(card), ref]) if (chat()!.shows(text)) expect(shown(message).text, JSON.stringify(over)).toContain(text); else expect(deciding(message), JSON.stringify(over)).toEqual([]);
      }
    });

    it("8. replaces a card completely", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const ref = await post(), before = shown(ref).sent, calls = h.platform.calls();
      expect(await chat()!.update(h.channel, ref, sampleCard(h.adapter, { edition: 2 }), signal()), "the same message").toEqual({ kind: "sent", message: ref });
      // What a person typed or chose in the card is gone only when the platform gets another card, although it says the same.
      expect([h.platform.calls() - calls, shown(ref).sent === before]).toEqual([1, false]);
      expect(deciding(ref)).toEqual(["approve", "reject"]); keepsQuiet(ref, inside(sampleCard(h.adapter)));
      expect((await chat()!.update(h.channel, ref, sampleCard(h.adapter, { edition: 3, closed: true }), signal())).kind).toBe("sent");
      expect(deciding(ref)).toEqual([]); keepsQuiet(ref, inside(sampleCard(h.adapter)));
      expect(shown(ref).text).toContain("Approved"); expect(shown(ref).text).toContain("Anna Weber"); expect(shown(ref).text).not.toContain("Refund 40 EUR");
      h.platform.fail("message-gone", 1);
      const made = h.platform.calls();
      expect([await chat()!.update(h.channel, ref, sampleCard(h.adapter), signal()), h.platform.calls() - made]).toEqual([GONE, 1]);
    });

    const receive = (request: SignedRequest, channel = h.channel): Promise<Inbound> => chat()!.receive(channel, request, now());
    it("9. reads a press: whose card, which version, who, what, why and where", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const card = sampleCard(h.adapter), ref = await post(card), located = await h.adapter.locate(h.channel, h.who, signal());
      const yes = h.platform.press(ref, "approve"), no = h.platform.press(ref, "reject", { reason: "Overpriced" });
      const first = await receive(yes), second = await receive(no);
      expect(first).toEqual({ kind: "click", delivery: expect.any(String), externalId: located.kind === "located" ? located.externalId : "", clickKey: card.clickKey, revision: 2, approve: true, reason: "", message: ref });
      expect(second).toMatchObject({ approve: false, reason: "Overpriced", clickKey: card.clickKey });
      expect(await receive(h.platform.press(ref, "approve", { reason: "Affordable, as agreed" })), "a reason counts for both").toMatchObject({ approve: true, reason: "Affordable, as agreed" });
      expect(await receive(yes), "a repeat is the same press").toEqual(first);
      const found = await h.adapter.check({ ...h.channel, config: h.typed }, signal());
      expect(await receive(yes, { ...h.channel, config: { ...h.typed, ...(found.kind === "ok" ? found.config : {}) } }), "with nothing stored but what was typed and found").toEqual(first);
      const third = await receive(h.platform.press(ref, "approve"));
      expect(new Set([first, second, third].map((inbound) => inbound.kind === "click" && inbound.delivery)).size).toBe(3);
      expect(await receive(h.platform.press(ref, "approve", { by: "somebody-else" }))).toMatchObject({ kind: "click", externalId: "somebody-else" });
      logHoldsNone(["Overpriced", "Affordable", ref.conversation, card.clickKey]);
    });

    it("10. refuses what the platform did not send", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      // One word, so that it would be found in a body that is encoded too.
      const card = sampleCard(h.adapter), ref = await post(card), reason = "Overpriced";
      for (const forge of ["signature", "empty", "old", "app", "tenant"] as const) await expect(receive(h.platform.press(ref, "approve", { forge, reason })), forge).rejects.toBeInstanceOf(InboundRefused);
      // Only then the channel is read again, because its secret may be another one by now.
      await expect(receive(h.platform.press(ref, "approve", { forge: "signature", reason }))).rejects.toMatchObject({ status: 401 });
      // In a group everybody could press.
      expect(await receive(h.platform.press(ref, "approve", { forge: "group", reason })).catch((error: unknown) => error instanceof InboundRefused ? "refused" : error)).toSatisfy((answer: unknown) => answer === "refused" || (answer as Inbound).kind === "ignored");
      const real = h.platform.press(ref, "approve", { reason }), other = (body: string): SignedRequest => ({ header: (name) => real.header(name), body: new TextEncoder().encode(body) });
      for (const body of ["", "{}", "not the format", JSON.stringify([1])]) await expect(receive(other(body)), body).rejects.toBeInstanceOf(InboundRefused);
      await expect(receive({ header: () => null, body: real.body }), "no headers").rejects.toBeInstanceOf(InboundRefused);
      const empty = (values: OpenChannel["config"]) => Object.fromEntries(Object.keys(values).map((key) => [key, ""]));
      for (const channel of [...(h.ownSignature ? [] : [saved({ secret: {} })]), saved({ config: {} }), saved({ secret: empty(h.channel.secret), config: empty(h.channel.config) })]) await expect(receive(real, channel), "nothing to compare with").rejects.toBeInstanceOf(InboundRefused);
      // Anybody can sign with nothing.
      for (const secret of [{}, empty(h.channel.secret)]) await expect(receive(h.platform.press(ref, "approve", { forge: "empty" }), saved({ secret })), `signed with an empty secret, for ${JSON.stringify(secret)}`).rejects.toBeInstanceOf(InboundRefused);
      logHoldsNone([reason, ref.conversation, card.clickKey]);
    });

    it("10. refuses a press that is signed with a secret that was replaced", async ({ skip }) => {
      skip(!chat(), NO_CHAT); skip(Boolean(h.ownSignature), "No secret of the channel proves a press.");
      const card = sampleCard(h.adapter), ref = await post(card), press = h.platform.press(ref, "approve", { reason: "Overpriced" });
      expect((await receive(press)).kind).toBe("click");
      await expect(receive(press, saved({ secret: replaced() })), "as a wrong signature").rejects.toMatchObject({ status: 401 });
      expect((await receive(press)).kind).toBe("click");
      logHoldsNone(["Overpriced", ref.conversation, card.clickKey]);
    });

    it("11. ignores the button of a test and what it does not know, and never answers with a result", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const sent = await h.adapter.notify(h.channel, h.address, [sampleNotice({ probe: true })], signal());
      if (sent.kind !== "sent" || !sent.message) throw new Error("Not sent.");
      expect(shown(sent.message).buttons).toContain("probe");
      const inbounds = [await receive(h.platform.press(sent.message, "probe")), await receive(h.platform.press(await post(), "unknown"))];
      expect(inbounds).toEqual([{ kind: "ignored" }, { kind: "ignored" }]);
      for (const inbound of [...inbounds, await receive(h.platform.press(await post(), "approve"))]) {
        const answer = chat()!.acknowledge(inbound);
        expect(answer.status).toBe(200);
        expect(JSON.stringify(answer.body)).not.toMatch(/approved|rejected|decided/i);
      }
    });

    it("12. receives the same over an outbound connection, and acknowledges only what was saved", async ({ skip }) => {
      skip(!chat()?.listen, "This adapter receives at an address only.");
      const stop = new AbortController(), up: boolean[] = [], saved: Inbound[] = [];
      let broken = false, answer: Accepted = "saved";
      const listening = chat()!.listen!(h.channel, { up: async (connected) => { up.push(connected); }, received: async (inbound) => { if (broken) throw new Error("database down"); if (answer === "saved") saved.push(inbound); return answer; } }, stop.signal);
      await vi.waitFor(() => expect(up).toEqual([true]));
      const ref = await post(), probe = await h.adapter.notify(h.channel, h.address, [sampleNotice({ probe: true })], signal()), presses = [h.platform.press(ref, "approve"), h.platform.press(ref, "reject", { reason: "Overpriced" }), h.platform.press(ref, "approve", { by: "somebody-else" }),
        h.platform.press(ref, "unknown"), ...(probe.kind === "sent" && probe.message ? [h.platform.press(probe.message, "probe")] : [])];
      // Whatever proves the way in, also what has no other use.
      for (const press of presses) expect([await h.platform.push!(press), saved.splice(0)]).toEqual([true, [await receive(press)]]);
      for (const forge of ["app", "tenant", "group"] as const) { await h.platform.push!(h.platform.press(ref, "approve", { forge })); expect(saved.splice(0).filter(({ kind }) => kind === "click"), forge).toEqual([]); }
      answer = "prove_again";
      expect([await h.platform.push!(h.platform.press(ref, "reject")), await h.platform.push!(h.platform.press(ref, "unknown"))], "the settings changed meanwhile").toEqual([false, false]);
      broken = true;
      expect(await h.platform.push!(h.platform.press(ref, "reject")), "the database is down").toBe(false);
      h.platform.disconnect!();
      await vi.waitFor(() => expect(up.slice(0, 2), "it says that the connection is lost").toEqual([true, false]));
      const stopped = Date.now(); stop.abort();
      expect(await listening).toMatchObject({ kind: "retry" });
      expect(Date.now() - stopped).toBeLessThan(1500);
      logHoldsNone(["Overpriced", ref.conversation, sampleCard(h.adapter).clickKey]);
    });

    it("12. is up when the platform greeted it, and stays up while the platform replaces the connection", async ({ skip }) => {
      skip(!chat()?.listen, "This adapter receives at an address only.");
      const stop = new AbortController(), up: boolean[] = [], before = h.platform.calls(), ref = await post();
      h.platform.greet!(false);
      const listening = chat()!.listen!(h.channel, { up: async (connected) => { up.push(connected); }, received: async () => "saved" }, stop.signal);
      await vi.waitFor(() => expect(h.platform.calls()).toBeGreaterThan(before + 1));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(up, "connected, and not greeted yet").toEqual([]);
      h.platform.greet!(true);
      await vi.waitFor(() => expect(up).toEqual([true]));
      if (h.platform.recycle) {
        const closed = h.platform.recycle();
        expect(await h.platform.push!(h.platform.press(ref, "approve")), "a press meanwhile").toBe(true);
        await closed; await new Promise((resolve) => setTimeout(resolve, 100));
        expect([await h.platform.push!(h.platform.press(ref, "approve")), up], "a press after it").toEqual([true, [true]]);
      }
      stop.abort(); await listening;
    });

    it("12. ends when the login of the outbound connection is refused, and does not try for ever", async ({ skip }) => {
      skip(!chat()?.listen, "This adapter receives at an address only.");
      const stop = new AbortController(), up: boolean[] = [], listen = (channel: OpenChannel) => Promise.race([chat()!.listen!(channel, { up: async (connected) => { up.push(connected); }, received: async () => "saved" }, stop.signal), new Promise((resolve) => setTimeout(resolve, 2000, "It still tries."))]);
      const before: boolean[] = [], stopBefore = new AbortController(), worked = chat()!.listen!(h.channel, { up: async (connected) => { before.push(connected); }, received: async () => "saved" }, stopBefore.signal);
      await vi.waitFor(() => expect(before).toEqual([true]));
      stopBefore.abort(); await worked;
      try {
        expect(await listen(saved({ secret: replaced() })), "after the secret was replaced").toMatchObject({ kind: "broken", code: "login_refused" });
        expect(await listen(saved({ secret: {} })), "without a secret").toMatchObject({ kind: "broken" });
        h.platform.fail("login-refused", Infinity);
        expect(await listen(h.channel)).toMatchObject({ kind: "broken", code: "login_refused" });
        expect(up).toEqual([]);
      } finally { stop.abort(); }
    });
  });
}
