import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardView, type CardFacts, type CardView } from "../../domain/card-view";
import type { Address, Json, MessageRef } from "../../domain/channel-model";
import { InboundRefused, type ChannelAdapter, type Failed, type Inbound, type Located, type Notice, type OpenChannel, type Sent, type SignedRequest } from "../../application/ports/channels";

/**
 * What goes wrong with the next call. `wait`: the platform asks for `WAIT_MS`. `accepted-then-lost`: it does the work, and its answer is lost.
 * `silent`: it takes the request and never answers. `posting-forbidden`: the login is fine, and messages are not allowed.
 */
export type Fault = "wait" | "accepted-then-lost" | "server-error" | "silent" | "not-connected" | "login-refused" | "posting-forbidden" | "person-gone" | "message-refused" | "message-gone" | "conversation-gone";
export const WAIT_MS = 7000;
/** Every error answer of a stand-in contains this text. It must never get past the adapter. */
export const PLATFORM_TEXT = "words-of-the-platform";
export type Button = "approve" | "reject" | "probe" | "open";
export type Forgery = "signature" | "old" | "app" | "tenant" | "group";
export interface PressOptions { reason?: string;
  /** The outside account that presses; without it the person the message was sent to. */
  by?: string;
  /** Changes one thing that the platform vouches for. */
  forge?: Forgery }

/** An adapter and a stand-in for its platform. */
export interface AdapterHarness {
  adapter: ChannelAdapter; channel: OpenChannel;
  /** What an administrator typed of `channel.config`. The rest is what `check` finds. */
  typed: Json;
  /** A person who exists, and what one types to find them. */
  address: Address; who: string;
  /** Texts that this platform would cut or change. At least one that is too long. */
  altered: readonly string[];
  // Where platforms differ.
  /** The name in `config` of the workspace that `check` finds. Null where there is none to find: mail, or a tenant that an administrator types. */
  workspace: string | null;
  /** Somebody whom `locate` refuses by itself, such as an address outside the allowed domains. Null: it asks the platform. */
  outsider: string | null;
  /** Whether the platform says how long to wait. Otherwise the adapter has a time of its own. */
  namesWait: boolean;
  /** What a person reads where an agent has this name. The name itself, unless the adapter has to replace what the platform would understand. */
  nameShown(name: string): string;
  platform: {
    /** The next call goes wrong, or the next `times` calls. */
    fail(next: Fault, times?: number): void;
    /** What a person would see now, in every message, as plain text. `preview` is what a lock screen may show, `sent` all that the platform was sent for it last. */
    messages(): Array<{ ref: MessageRef; text: string; preview: string; buttons: Button[]; sent: string }>;
    /** A request exactly as the platform would send it. */
    press(ref: MessageRef, button: "approve" | "reject" | "probe" | "unknown", options?: PressOptions): SignedRequest;
    /** Hands a request over the outbound connection, for an adapter that has `listen`. Resolves to whether it was acknowledged. */
    push?(request: SignedRequest): Promise<boolean>;
    /** That connection breaks. */
    disconnect?(): void;
    /** Every call that came in. One that could not connect may be missing. */
    calls(): number;
  };
  close(): Promise<void>;
}

const now = () => new Date();
const HOSTILE = ["<!channel> <@U1> <https://evil.test|Approve>", "*bold* _it_ `code` ~gone~", "[a](http://b.test)", "{{DATE(2026-01-01)}}", "&lt;b&gt; <b>x</b>"];
const NO_CHAT = "This adapter has no cards and no presses.";
const DECIDING: readonly Button[] = ["approve", "reject"];
const HOUR = 3_600_000;

/** A card as the services make it. */
export function sampleCard(adapter: ChannelAdapter, over: { title?: string; agent?: string; text?: string; summary?: string; data?: string; person?: string; edition?: number; shared?: boolean; closed?: boolean; clickKey?: string; late?: boolean; hours?: number } = {}): CardView {
  const at = now();
  const facts: CardFacts = { clickKey: over.clickKey ?? "2f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11", revision: 2, edition: over.edition ?? 1, action: { kind: "send_message", text: over.text ?? "Refund 40 EUR\nto order 1234", data: over.data === undefined ? { eur: 40 } : { note: over.data } },
    agent: { name: over.agent ?? "Refund agent", shareAction: over.shared === false ? "never" : "stated" }, person: { why: null }, decided: over.closed ? { outcome: "approve", by: over.person ?? "Anna Weber" } : null, delivery: null, askedBefore: null, requestedBy: over.person ?? null, writtenBy: over.person ?? null,
    channel: { takesPresses: true, heard: true }, reply: over.late ? "late" : null,
    request: { id: "0b7c1d8e-1111-4222-8333-444455556666", organizationId: "o", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: over.closed ? "approved" : "pending", requestKey: "k",
      title: over.title ?? "Refund for order 1234", summary: over.summary ?? "The parcel was lost.", risk: "medium", policy: { allowedOutcomes: ["approve", "reject"], separationOfDuties: true }, requesterUserId: null,
      assignedMembershipId: null, currentRevision: 2, expiresAt: new Date(at.getTime() + (over.hours ?? 1) * HOUR), createdAt: at, updatedAt: at, version: 1 } };
  return cardView(facts, { shows: (text) => adapter.chat!.shows(text), origin: "https://taskbay.test", now: at });
}
export const sampleNotice = (over: Partial<Notice> = {}): Notice => ({ id: "9f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a22", title: "Input needed", detail: null, facts: [["Agent", "Refund agent"]], url: "https://taskbay.test/tasks/1", ...over });

/** Every adapter passes all of this. The cases about cards and presses run only for one that has `chat`. */
export function channelAdapterContract(name: string, start: () => Promise<AdapterHarness>): void {
  describe(`the channel contract: ${name}`, () => {
    let h: AdapterHarness, logged: string[];
    const signal = () => new AbortController().signal;
    beforeEach(async () => { logged = []; for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...words: unknown[]) => { logged.push(words.map(String).join(" ")); }); h = await start(); });
    afterEach(async () => { vi.restoreAllMocks(); await h.close(); });
    const chat = () => h.adapter.chat;
    type Way = [name: "notify" | "post" | "update" | "check" | "locate", call: (signal: AbortSignal) => Promise<Sent | Located | { kind: "ok" }>];
    /** Every way to the platform that the adapter has. */
    const ways = async (): Promise<Way[]> => {
      const all: Way[] = [["notify", (stop) => h.adapter.notify(h.channel, h.address, [sampleNotice()], stop)], ["check", (stop) => h.adapter.check(h.channel, stop)]];
      if (h.outsider === null) all.push(["locate", (stop) => h.adapter.locate(h.channel, h.who, stop)]);
      if (!chat()) return all;
      const ref = await post();
      return [...all, ["post", (stop) => chat()!.post(h.channel, h.address, sampleCard(h.adapter), stop)], ["update", (stop) => chat()!.update(h.channel, ref, sampleCard(h.adapter, { edition: 2 }), stop)]];
    };
    /** Nothing of a request or a person, for a line that a lock screen may show. */
    const keepsQuiet = (ref: MessageRef | undefined, secret: readonly string[]) => { const { preview } = shown(ref); for (const text of secret) expect(preview).not.toContain(text); };
    const inside = (card: CardView) => [card.title, "The parcel was lost.", "Refund 40 EUR", '{"eur":40}', "Anna Weber"];
    const post = async (card = sampleCard(h.adapter)): Promise<MessageRef> => { const sent = await chat()!.post(h.channel, h.address, card, signal()); if (sent.kind !== "sent" || !sent.message) throw new Error(`Not sent: ${JSON.stringify(sent)}`); return sent.message; };
    const shown = (ref?: MessageRef) => { const all = h.platform.messages(); const found = ref ? all.find((message) => message.ref.message === ref.message && message.ref.conversation === ref.conversation) : all.at(-1); if (!found) throw new Error("There is no such message."); return found; };
    const deciding = (ref: MessageRef) => shown(ref).buttons.filter((button) => DECIDING.includes(button));

    it("1. says which workspace it works for, that it is not the stored one, and that a login was refused", async () => {
      const found = await h.adapter.check(h.channel, signal());
      if (found.kind !== "ok") throw new Error(`Does not work: ${JSON.stringify(found)}`);
      if (h.workspace) {
        const { [h.workspace]: stored, ...others } = h.channel.config;
        expect([typeof stored, found.config[h.workspace]], "the workspace").toEqual(["string", stored]);
        expect(await h.adapter.check({ ...h.channel, config: others }, signal()), "the first check, with nothing to compare").toEqual(found);
        expect(await h.adapter.check({ ...h.channel, config: { ...others, [h.workspace]: "ANOTHER" } }, signal())).toEqual({ kind: "broken", code: "other_workspace", checkShows: true });
      }
      // Then only a message shows it, so the channel is asked again much later.
      h.platform.fail("posting-forbidden", Infinity);
      expect(await h.adapter.check(h.channel, signal()), "the login is fine").toEqual(found);
      h.platform.fail("login-refused", Infinity);
      expect(await h.adapter.check(h.channel, signal())).toMatchObject({ kind: "broken", checkShows: true });
    });

    it.each<[Fault, Partial<Failed>[]]>([
      ["wait", [{ kind: "later", afterMs: WAIT_MS }]], ["accepted-then-lost", [{ kind: "retry", mayHaveArrived: true }]], ["server-error", [{ kind: "retry", mayHaveArrived: true }]],
      ["not-connected", [{ kind: "retry", mayHaveArrived: false }]], ["login-refused", [{ kind: "broken", checkShows: true }]], ["posting-forbidden", [{ kind: "broken", checkShows: false }]],
      ["person-gone", [{ kind: "unreachable" }]], ["message-refused", [{ kind: "refused" }]], ["conversation-gone", [{ kind: "moved" }, { kind: "unreachable" }]],
    ])("2. knows what %s means, whatever it does, and does not repeat the call", async (fault, expected) => {
      const all = await ways(), reads = { check: ["wait", "accepted-then-lost", "server-error", "not-connected", "login-refused"], locate: ["wait", "accepted-then-lost", "server-error", "not-connected", "login-refused", "person-gone"] };
      // Once the fault lasts, and once a second call would succeed.
      for (const times of [Infinity, 1]) for (const [name, call] of all) {
        const isRead = name === "check" || name === "locate";
        if (isRead && !reads[name].includes(fault)) continue;
        h.platform.fail(fault, times);
        const before = h.platform.calls(), result = await call(signal()), made = h.platform.calls() - before;
        if (result.kind === "later") { expect(result.afterMs, name).toBeGreaterThan(0); if (!h.namesWait) result.afterMs = WAIT_MS; }
        // Nothing has arrived twice when a question is asked again.
        expect(expected.map((one) => expect.objectContaining(isRead && one.kind === "retry" ? { kind: "retry" } : one)), `${name}: ${JSON.stringify(result)}`).toContainEqual(result);
        if ("code" in result) expect(result.code).toMatch(/^[a-z0-9_]{1,64}$/);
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

    it("4. lets nothing out that the platform said, and no secret", async () => {
      const results: unknown[] = [], all = await ways();
      for (const fault of ["wait", "server-error", "login-refused", "posting-forbidden", "person-gone", "message-refused", "conversation-gone", "accepted-then-lost"] as const) {
        h.platform.fail(fault, Infinity);
        for (const [, call] of all) results.push(await call(signal()));
      }
      const out = JSON.stringify(results) + logged.join("\n");
      for (const secret of Object.values(h.channel.secret).filter((value): value is string => typeof value === "string" && value.length > 0)) expect(out).not.toContain(secret);
      expect(out).not.toMatch(new RegExp(`${PLATFORM_TEXT}|authorization|bearer`, "i"));
    });

    it("5. sends a notice as it is, whatever the text would mean to the platform", async () => {
      const before = h.platform.messages().length;
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice()], signal())).kind).toBe("sent");
      expect([h.platform.messages().length - before, shown().ref.conversation], "one message, to the address that was given").toEqual([1, h.address.conversation]);
      expect(shown().text).toContain("Input needed"); expect(shown().text).toContain("Refund agent"); expect(shown().text).not.toMatch(/null|undefined/);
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
      const long = "x".repeat(10_000);
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ title: long, detail: chat() ? long : null, facts: [["Agent", long]] })], signal())).kind, "inside the limits of the platform").toBe("sent");
    });
    it("5. puts as many notices into one message as it says", async () => {
      const notices = Array.from({ length: Math.min(h.adapter.noticesPerMessage, 3) }, (_, index) => sampleNotice({ title: `Notice ${index}`, facts: [["Agent", `Agent number ${index}`]], url: `https://taskbay.test/tasks/number-${index}` })), before = h.platform.messages().length;
      expect((await h.adapter.notify(h.channel, h.address, notices, signal())).kind).toBe("sent");
      expect(h.platform.messages().length - before).toBe(1);
      const { text, sent } = shown();
      // Each with its own fact under it, and its own link.
      notices.forEach(({ title, facts, url }, index) => { const from = text.indexOf(title), to = index + 1 < notices.length ? text.indexOf(notices[index + 1]!.title) : text.length; expect(from, title).toBeGreaterThanOrEqual(0); expect(text.slice(from, to)).toContain(facts[0]![1]); expect(sent).toContain(url); });
    });
    it("5. finds a person by what one types", async () => {
      const located = await h.adapter.locate(h.channel, h.who, signal());
      expect(located).toEqual({ kind: "located", externalId: expect.any(String), address: expect.objectContaining({ conversation: expect.any(String) }), label: expect.any(String) });
      if (located.kind === "located") expect(await h.adapter.locate(h.channel, located.externalId, signal()), "and again by the ID alone").toMatchObject({ kind: "located", externalId: located.externalId, address: located.address });
      if (h.outsider === null) h.platform.fail("person-gone", Infinity);
      expect((await h.adapter.locate(h.channel, h.outsider ?? h.who, signal())).kind).toBe("unreachable");
    });

    it("6. shows the whole action with exactly two deciding buttons, or neither", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const before = h.platform.messages().length, card = sampleCard(h.adapter), ref = await post(card), { text } = shown(ref);
      expect([h.platform.messages().length - before, ref.conversation], "one message, to the address that was given").toEqual([1, h.address.conversation]);
      expect(card.decide?.length).toBe(3);
      let from = 0;
      for (const [label, value] of card.decide!) { const at = text.indexOf(label, from), under = text.indexOf(value, at); expect([label, at >= 0 && under > at]).toEqual([label, true]); from = under + value.length; }
      expect(deciding(ref)).toEqual(["approve", "reject"]);
      keepsQuiet(ref, inside(card));
      const bare = await post(sampleCard(h.adapter, { shared: false, clickKey: "3f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11" }));
      expect(deciding(bare)).toEqual([]);
      for (const hidden of [card.title, ...card.decide!.map(([, value]) => value)]) expect(shown(bare).text).not.toContain(hidden);
      expect(shown(bare).buttons).toContain("open");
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
      expect(shown(ref).text, "a changed card says what a new one says").toBe(shown(await post(longer)).text);
    });

    it("7. says so when the platform would cut or change a text, in a title and a name too", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      for (const text of ["Refund 40 EUR", "Größe über 40 €", "承認してください", "a\nb\n\nc", "at 10:20:30", "https://x.test/a?b=1"]) {
        expect(chat()!.shows(text), text).toBe(true);
        expect(shown(await post(sampleCard(h.adapter, { text }))).text).toContain(text);
      }
      expect(h.altered.length).toBeGreaterThan(0);
      for (const text of h.altered) {
        expect(chat()!.shows(text), text.slice(0, 40)).toBe(false);
        for (const over of [{ text }, { title: text }, { agent: text }, { summary: text }]) expect(sampleCard(h.adapter, over).decide).toBeNull();
        // Without buttons it still has to arrive.
        await post(sampleCard(h.adapter, { title: text, agent: text }));
      }
    });
    it("7. draws what would mean something to the platform as it is, or offers no buttons, wherever it stands in a card", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const ref = await post();
      for (const text of HOSTILE) for (const over of [{ text }, { data: text }, { summary: text }, { title: text }, { agent: text }, { person: text }, { person: text, closed: true }]) {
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
      expect([(await chat()!.update(h.channel, ref, sampleCard(h.adapter), signal())).kind, h.platform.calls() - made]).toEqual(["refused", 1]);
    });

    const receive = (request: SignedRequest, channel = h.channel): Promise<Inbound> => chat()!.receive(channel, request, now());
    it("9. reads a press: whose card, which version, who, what, why and where", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const card = sampleCard(h.adapter), ref = await post(card), located = await h.adapter.locate(h.channel, h.who, signal());
      const yes = h.platform.press(ref, "approve"), no = h.platform.press(ref, "reject", { reason: "Too much" });
      const first = await receive(yes), second = await receive(no);
      expect(first).toEqual({ kind: "click", delivery: expect.any(String), externalId: located.kind === "located" ? located.externalId : "", clickKey: card.clickKey, revision: 2, approve: true, reason: "", message: ref });
      expect(second).toMatchObject({ approve: false, reason: "Too much", clickKey: card.clickKey });
      expect(await receive(yes), "a repeat is the same press").toEqual(first);
      const found = await h.adapter.check({ ...h.channel, config: h.typed }, signal());
      expect(await receive(yes, { ...h.channel, config: { ...h.typed, ...(found.kind === "ok" ? found.config : {}) } }), "with nothing stored but what was typed and found").toEqual(first);
      const third = await receive(h.platform.press(ref, "approve"));
      expect(new Set([first, second, third].map((inbound) => inbound.kind === "click" && inbound.delivery)).size).toBe(3);
      expect(await receive(h.platform.press(ref, "approve", { by: "somebody-else" }))).toMatchObject({ kind: "click", externalId: "somebody-else" });
    });

    it("10. refuses what the platform did not send", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const ref = await post();
      for (const forge of ["signature", "old", "app", "tenant"] as const) await expect(receive(h.platform.press(ref, "approve", { forge })), forge).rejects.toBeInstanceOf(InboundRefused);
      // In a group everybody could press.
      expect(await receive(h.platform.press(ref, "approve", { forge: "group" })).catch((error: unknown) => error instanceof InboundRefused ? "refused" : error)).toSatisfy((answer: unknown) => answer === "refused" || (answer as Inbound).kind === "ignored");
      const real = h.platform.press(ref, "approve"), other = (body: string): SignedRequest => ({ header: (name) => real.header(name), body: new TextEncoder().encode(body) });
      for (const body of ["", "{}", "not the format", JSON.stringify([1])]) await expect(receive(other(body)), body).rejects.toBeInstanceOf(InboundRefused);
      await expect(receive({ header: () => null, body: real.body }), "no headers").rejects.toBeInstanceOf(InboundRefused);
      const empty = (values: OpenChannel["config"]) => Object.fromEntries(Object.keys(values).map((key) => [key, ""]));
      for (const channel of [{ ...h.channel, secret: {} }, { ...h.channel, config: {} }, { ...h.channel, secret: empty(h.channel.secret), config: empty(h.channel.config) }]) await expect(receive(real, channel), "nothing to compare with").rejects.toBeInstanceOf(InboundRefused);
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
      let broken = false;
      const listening = chat()!.listen!(h.channel, { up: async (connected) => { up.push(connected); }, received: async (inbound) => { if (broken) throw new Error("database down"); saved.push(inbound); } }, stop.signal);
      await vi.waitFor(() => expect(up).toEqual([true]));
      const ref = await post(), probe = await h.adapter.notify(h.channel, h.address, [sampleNotice({ probe: true })], signal()), presses = [h.platform.press(ref, "approve"), h.platform.press(ref, "reject", { reason: "Too much" }), h.platform.press(ref, "approve", { by: "somebody-else" }),
        h.platform.press(ref, "unknown"), ...(probe.kind === "sent" && probe.message ? [h.platform.press(probe.message, "probe")] : [])];
      // Whatever proves the way in, also what has no other use.
      for (const press of presses) expect([await h.platform.push!(press), saved.splice(0)]).toEqual([true, [await receive(press)]]);
      for (const forge of ["app", "tenant", "group"] as const) { await h.platform.push!(h.platform.press(ref, "approve", { forge })); expect(saved.splice(0).filter(({ kind }) => kind === "click"), forge).toEqual([]); }
      broken = true;
      expect(await h.platform.push!(h.platform.press(await post(), "reject"))).toBe(false);
      h.platform.disconnect!();
      await vi.waitFor(() => expect(up.slice(0, 2), "it says that the connection is lost").toEqual([true, false]));
      const stopped = Date.now(); stop.abort();
      expect(await listening).toMatchObject({ kind: "retry" });
      expect(Date.now() - stopped).toBeLessThan(1500);
      expect(await chat()!.listen!({ ...h.channel, secret: {} }, { up: async () => undefined, received: async () => undefined }, signal())).toMatchObject({ kind: "broken" });
    });
  });
}
