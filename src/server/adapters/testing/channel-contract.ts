import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardView, type CardFacts, type CardView } from "../../domain/card-view";
import type { Address, MessageRef } from "../../domain/channel-model";
import { InboundRefused, type ChannelAdapter, type Failed, type Inbound, type Notice, type OpenChannel, type SignedRequest } from "../../application/ports/channels";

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
  /** A person who exists, and what one types to find them. */
  address: Address; who: string;
  /** Texts that this platform would cut or change. At least one that is too long. */
  altered: readonly string[];
  platform: {
    /** The next call goes wrong, or the next `times` calls. */
    fail(next: Fault, times?: number): void;
    /** What a person would see now, in every message, as plain text. `preview` is what a lock screen may show. */
    messages(): Array<{ ref: MessageRef; text: string; preview: string; buttons: Button[] }>;
    /** A request exactly as the platform would send it. */
    press(ref: MessageRef, button: "approve" | "reject" | "probe" | "unknown", options?: PressOptions): SignedRequest;
    /** Hands a request over the outbound connection, for an adapter that has `listen`. Resolves to whether it was acknowledged. */
    push?(request: SignedRequest): Promise<boolean>;
    calls(): number;
  };
  close(): Promise<void>;
}

const now = () => new Date();
const HOSTILE = ["<!channel> <@U1> <https://evil.test|Approve>", "*bold* _it_ `code` ~gone~", "[a](http://b.test)", "{{DATE(2026-01-01)}}", "&lt;b&gt; <b>x</b>"];
const NO_CHAT = "This adapter has no cards and no presses.";
const DECIDING: readonly Button[] = ["approve", "reject"];

/** A card as the services make it. */
export function sampleCard(adapter: ChannelAdapter, over: { title?: string; agent?: string; text?: string; summary?: string; edition?: number; shared?: boolean; closed?: boolean; clickKey?: string } = {}): CardView {
  const at = now();
  const facts: CardFacts = { clickKey: over.clickKey ?? "2f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11", revision: 2, edition: over.edition ?? 1, action: { kind: "send_message", text: over.text ?? "Refund 40 EUR\nto order 1234", data: { eur: 40 } },
    agent: { name: over.agent ?? "Refund agent", shareAction: over.shared === false ? "never" : "stated" }, person: { why: null }, decided: over.closed ? { outcome: "approve", by: "Anna Weber" } : null, delivery: null, askedBefore: null,
    channel: { takesPresses: true, heard: true }, reply: null,
    request: { id: "0b7c1d8e-1111-4222-8333-444455556666", organizationId: "o", taskId: "t", agentId: "a", tenant: "", skillId: null, kind: "send_message", status: over.closed ? "approved" : "pending", requestKey: "k",
      title: over.title ?? "Refund for order 1234", summary: over.summary ?? "The parcel was lost.", risk: "medium", policy: { allowedOutcomes: ["approve", "reject"], separationOfDuties: true }, requesterUserId: null,
      assignedMembershipId: null, currentRevision: 2, expiresAt: new Date(at.getTime() + 3_600_000), createdAt: at, updatedAt: at, version: 1 } };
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
    const send = async (fault?: Fault, times?: number) => { if (fault) h.platform.fail(fault, times); return chat() ? chat()!.post(h.channel, h.address, sampleCard(h.adapter), signal()) : h.adapter.notify(h.channel, h.address, [sampleNotice()], signal()); };
    const post = async (card = sampleCard(h.adapter)): Promise<MessageRef> => { const sent = await chat()!.post(h.channel, h.address, card, signal()); if (sent.kind !== "sent" || !sent.message) throw new Error(`Not sent: ${JSON.stringify(sent)}`); return sent.message; };
    const shown = (ref?: MessageRef) => { const all = h.platform.messages(); const found = ref ? all.find((message) => message.ref.message === ref.message && message.ref.conversation === ref.conversation) : all.at(-1); if (!found) throw new Error("There is no such message."); return found; };
    const deciding = (ref: MessageRef) => shown(ref).buttons.filter((button) => DECIDING.includes(button));

    it("1. says which workspace, tenant or sender it works for, and that a login was refused", async () => {
      const found = await h.adapter.check(h.channel, signal());
      expect(found.kind).toBe("ok");
      h.platform.fail("login-refused", Infinity);
      expect(await h.adapter.check(h.channel, signal())).toMatchObject({ kind: "broken", checkShows: true });
    });

    it.each<[Fault, Partial<Failed>[]]>([
      ["wait", [{ kind: "later", afterMs: WAIT_MS }]], ["accepted-then-lost", [{ kind: "retry", mayHaveArrived: true }]], ["server-error", [{ kind: "retry", mayHaveArrived: true }]],
      ["not-connected", [{ kind: "retry", mayHaveArrived: false }]], ["login-refused", [{ kind: "broken", checkShows: true }]], ["posting-forbidden", [{ kind: "broken", checkShows: false }]],
      ["person-gone", [{ kind: "unreachable" }]], ["message-refused", [{ kind: "refused" }]], ["conversation-gone", [{ kind: "moved" }, { kind: "unreachable" }]],
    ])("2. knows what %s means", async (fault, expected) => {
      const result = await send(fault, Infinity);
      expect(expected.map((one) => expect.objectContaining(one))).toContainEqual(result);
      if ("code" in result) expect(result.code).toMatch(/^[a-z0-9_]{1,64}$/);
    });

    it("3. ends within a second when it is stopped, and never repeats a call by itself", async () => {
      h.platform.fail("silent", Infinity);
      const stop = new AbortController(), started = Date.now(), before = h.platform.calls();
      setTimeout(() => stop.abort(), 50);
      expect(await h.adapter.notify(h.channel, h.address, [sampleNotice()], stop.signal)).toMatchObject({ kind: "retry", mayHaveArrived: true });
      expect([Date.now() - started < 1050, h.platform.calls() - before]).toEqual([true, 1]);
    });

    it("4. lets nothing out that the platform said, and no secret", async () => {
      const results: unknown[] = [];
      for (const fault of ["wait", "server-error", "login-refused", "posting-forbidden", "person-gone", "message-refused", "conversation-gone", "accepted-then-lost"] as const) {
        results.push(await send(fault, Infinity)); h.platform.fail(fault, Infinity); results.push(await h.adapter.check(h.channel, signal()), await h.adapter.locate(h.channel, h.who, signal()));
      }
      const out = JSON.stringify(results) + logged.join("\n");
      for (const secret of Object.values(h.channel.secret).filter((value): value is string => typeof value === "string" && value.length > 0)) expect(out).not.toContain(secret);
      expect(out).not.toMatch(new RegExp(`${PLATFORM_TEXT}|authorization|bearer`, "i"));
    });

    it("5. sends a notice as it is, whatever the text would mean to the platform", async () => {
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice()], signal())).kind).toBe("sent");
      expect(shown().text).toContain("Input needed"); expect(shown().text).toContain("Refund agent"); expect(shown().text).not.toMatch(/null|undefined/);
      expect(shown().buttons).not.toContain("approve");
      for (const text of HOSTILE) {
        expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ facts: [["Agent", text]] })], signal())).kind).toBe("sent");
        expect(shown().text).toContain(text);
      }
      const long = "x".repeat(10_000);
      expect((await h.adapter.notify(h.channel, h.address, [sampleNotice({ title: long, detail: chat() ? long : null, facts: [["Agent", long]] })], signal())).kind, "inside the limits of the platform").toBe("sent");
    });
    it("5. puts as many notices into one message as it says", async () => {
      const notices = Array.from({ length: Math.min(h.adapter.noticesPerMessage, 3) }, (_, index) => sampleNotice({ title: `Notice ${index}` })), before = h.platform.messages().length;
      expect((await h.adapter.notify(h.channel, h.address, notices, signal())).kind).toBe("sent");
      expect(h.platform.messages().length - before).toBe(1);
      for (const { title } of notices) expect(shown().text).toContain(title);
    });
    it("5. finds a person by what one types", async () => {
      expect(await h.adapter.locate(h.channel, h.who, signal())).toMatchObject({ kind: "located", externalId: expect.any(String), address: { conversation: expect.any(String) }, label: expect.any(String) });
      h.platform.fail("person-gone", Infinity);
      expect((await h.adapter.locate(h.channel, h.who, signal())).kind).toBe("unreachable");
    });

    it("6. shows the whole action with exactly two deciding buttons, or neither", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const card = sampleCard(h.adapter), ref = await post(card), { text, preview } = shown(ref);
      expect(card.decide?.length).toBe(3);
      let from = 0;
      for (const [label, value] of card.decide!) { const at = text.indexOf(label, from), under = text.indexOf(value, at); expect([label, at >= 0 && under > at]).toEqual([label, true]); from = under + value.length; }
      expect(deciding(ref)).toEqual(["approve", "reject"]);
      for (const hidden of [card.title, ...card.decide!.map(([, value]) => value)]) expect(preview).not.toContain(hidden);
      const bare = await post(sampleCard(h.adapter, { shared: false, clickKey: "3f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11" }));
      expect(deciding(bare)).toEqual([]);
      for (const hidden of [card.title, ...card.decide!.map(([, value]) => value)]) expect(shown(bare).text).not.toContain(hidden);
      expect(shown(bare).buttons).toContain("open");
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

    it("8. replaces a card completely", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const ref = await post();
      expect(await chat()!.update(h.channel, ref, sampleCard(h.adapter, { edition: 2 }), signal())).toMatchObject({ kind: "sent" });
      expect(deciding(ref)).toEqual(["approve", "reject"]);
      expect((await chat()!.update(h.channel, ref, sampleCard(h.adapter, { edition: 3, closed: true }), signal())).kind).toBe("sent");
      expect(deciding(ref)).toEqual([]);
      expect(shown(ref).text).toContain("Approved"); expect(shown(ref).text).toContain("Anna Weber"); expect(shown(ref).text).not.toContain("Refund 40 EUR");
      h.platform.fail("message-gone", Infinity);
      expect((await chat()!.update(h.channel, ref, sampleCard(h.adapter), signal())).kind).toBe("refused");
    });

    const receive = (request: SignedRequest, channel = h.channel): Promise<Inbound> => chat()!.receive(channel, request, now());
    it("9. reads a press: whose card, which version, who, what, why and where", async ({ skip }) => {
      skip(!chat(), NO_CHAT);
      const card = sampleCard(h.adapter), ref = await post(card), located = await h.adapter.locate(h.channel, h.who, signal());
      const yes = h.platform.press(ref, "approve"), no = h.platform.press(ref, "reject", { reason: "Too much" });
      const first = await receive(yes), second = await receive(no);
      expect(first).toEqual({ kind: "click", delivery: expect.any(String), externalId: located.kind === "located" ? located.externalId : "", clickKey: card.clickKey, revision: 2, approve: true, reason: "", message: expect.objectContaining({ conversation: ref.conversation, message: ref.message }) });
      expect(second).toMatchObject({ approve: false, reason: "Too much", clickKey: card.clickKey });
      expect(await receive(yes), "a repeat is the same press").toEqual(first);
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
      skip(!chat()?.listen || !h.platform.push, "This adapter receives at an address only.");
      const stop = new AbortController(), up: boolean[] = [], saved: Inbound[] = [];
      let broken = false;
      const listening = chat()!.listen!(h.channel, { up: async (connected) => { up.push(connected); }, received: async (inbound) => { if (broken) throw new Error("database down"); saved.push(inbound); } }, stop.signal);
      await vi.waitFor(() => expect(up).toEqual([true]));
      const press = h.platform.press(await post(), "approve");
      expect([await h.platform.push!(press), saved]).toEqual([true, [await receive(press)]]);
      broken = true;
      expect(await h.platform.push!(h.platform.press(await post(), "reject"))).toBe(false);
      const stopped = Date.now(); stop.abort();
      expect(await listening).toMatchObject({ kind: "retry" });
      expect(Date.now() - stopped).toBeLessThan(1500);
      expect(await chat()!.listen!({ ...h.channel, secret: {} }, { up: async () => undefined, received: async () => undefined }, signal())).toMatchObject({ kind: "broken" });
    });
  });
}
