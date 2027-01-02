import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asking, onEachDatabase, pause, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { fakeChannel, type FakeChannel } from "../../adapters/testing/fake-channel";
import type { PersonActor } from "../../application/ports/actor";
import type { ChannelAdapter, ChannelPorts, Sent } from "../../application/ports/channels";
import { RateLimitError } from "../../application/ports/rate-limit";
import { channelSecretPlace } from "../../application/ports/secret-box";
import { linkCode, sendCode } from "../../application/services/channels/code-delivery";
import { MAX_TRIES } from "../../application/services/channels/my-channels";
import { openChannel } from "../../application/services/channels/wiring";
import { cardView } from "../../domain/card-view";
import type { ChannelRecord, ChannelsAllowed, ChannelState, DeliveryRecord, PersonalChannelKind } from "../../domain/channel-model";
import { peopleService, readAccessAdministration } from "../access-administration";
import { channelUnitOfWork } from "./ports";
import { confirmLinkSchema, createMyChannels, myChoiceSchema, parseLinkId, startLinkSchema } from "./my-channels";
import { channelWiring } from "./wiring";

const ALLOWED: ChannelsAllowed = { webhook: false, slack: true, teams: false, emailHosts: ["smtp.example.com"], testOrigin: null };
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
const still = new AbortController().signal;

onEachDatabase("linking an account", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, store: ReturnType<typeof channelStore>, slack: ChannelRecord, mail: ChannelRecord, fakes: Record<"slack" | "email", FakeChannel>, shift = 0;
  const clock = { now: () => new Date(Date.now() + shift) }, pass = (ms: number) => { shift += ms; };
  const work = <T>(run: (ports: ChannelPorts) => Promise<T>) => channelUnitOfWork({ orm: w.orm }).run(run);
  const mine = (allowed = ALLOWED) => createMyChannels({ orm: w.orm, allowed, clock });
  const wiring = () => ({ ...channelWiring("channel-delivery", { orm: w.orm, allowed: ALLOWED, adapters: { slack: fakes.slack.adapter, teams: undefined, email: fakes.email.adapter } }), clock });
  const stored = async (kind: "slack" | "email") => {
    const id = randomUUID(), fake = fakes[kind];
    return store.channel(kind, { id, config: fake.channel.config, secret: await new VaultSecretBox().seal(channelSecretPlace({ organizationId: w.org, id }), fake.channel.secret) });
  };

  beforeAll(async () => { ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => {
    vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_AUTH_ORIGIN", "https://taskbay.test"); vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "ab".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "k");
    for (const table of ["channel_deliveries", "channel_accounts", "channels", "security_rate_buckets"]) await store.sql(`delete from ${table}`);
    await store.sql("update outbox_messages set status = 'processed' where status = 'pending'");
    await store.sql("update memberships set quiet_hours_json = null, signed_in_at = now()");
    for (const who of [w.admin, w.alice, w.bob, w.carol]) await w.enabled(who, true);
    shift = 0;
    fakes = { slack: fakeChannel("slack", { people: { "alice@example.com": "U-ALICE", "bob@example.com": "U-BOB", "carol@example.com": "U-CAROL", "shared@example.com": "U-SHARED", ...Object.fromEntries(Array.from({ length: 12 }, (_, one) => [`stranger${one}@example.com`, `U-STRANGER${one}`])) } }), email: fakeChannel("email") };
    slack = await stored("slack"); mail = await stored("email");
  });

  /** What the delivery loop does with the next code: takes its message, has the service send it, and settles the row with the answer. */
  const deliver = async (kind: "slack" | "email" = "slack", adapter: ChannelAdapter = fakes[kind].adapter): Promise<Sent | undefined> => {
    const now = clock.now(), [row] = await work(({ channels }) => channels.claim(kind, "worker", now, new Date(now.getTime() + MINUTE), { pace: adapter.pace, notices: 1 }));
    if (!row) return undefined;
    const { account, channel } = await work(async ({ channels }) => ({ account: (await channels.findAccount(w.org, row.accountId))!, channel: (await channels.findById(row.channelId))! }));
    const settle = (settlement: Parameters<ChannelPorts["channels"]["settle"]>[2]) => work(({ channels }) => channels.settle("worker", row, settlement, clock.now()));
    if (account.state !== "pending") { await settle({ row: { status: "skipped" } }); return undefined; }
    const opened = await openChannel(channel, wiring());
    if (typeof opened === "string") throw new Error(opened);
    const answer = await sendCode(wiring(), adapter, opened, row, still);
    await settle(answer.kind === "sent" ? { row: { status: "sent", ...(answer.message ? { message: answer.message } : {}) } } : answer.kind === "unreachable" ? { row: { status: "failed", errorCode: answer.code }, account: { problem: answer.code } } : { row: { status: "pending", availableAt: clock.now() } });
    return answer;
  };
  const inbox = (externalId: string, kind: "slack" | "email" = "slack") => fakes[kind].platform.messages().filter(({ ref }) => ref.conversation === (kind === "slack" ? `D-${externalId}` : externalId)).map(({ text }) => text);
  const codeIn = (text: string | undefined) => /Code (\d{4} \d{4}) /.exec(text ?? "")![1]!;
  const view = async (who: PersonActor, kind: PersonalChannelKind = "slack") => (await mine().read(who)).channels.find((channel) => channel.kind === kind)!;
  const row = (id: string) => store.run((channels) => channels.findAccount(w.org, id));
  const live = async (who: PersonActor) => (await store.run((channels) => channels.accountsOf(w.org, [who.membershipId]))).filter(({ state }) => state === "linked");
  /** A person asks for a code, and a worker sends it. */
  const asks = async (who: PersonActor, typed: string, kind: "slack" | "email" = "slack") => { const { accountId } = await mine().startLink(who, kind, typed); await deliver(kind); const account = (await row(accountId))!; return { accountId, code: linkCode(new VaultSecretBox(), account)! }; };
  const links = async (who: PersonActor, typed: string, kind: "slack" | "email" = "slack") => { const { accountId, code } = await asks(who, typed, kind); await mine().confirm(who, accountId, code); pass(2 * MINUTE); return accountId; };
  const wrong = (code: string) => String((Number(code) + 1) % 100_000_000).padStart(8, "0");
  const refusal = (attempt: Promise<unknown>) => attempt.then(() => "fine", (error: { status?: number; message: string }) => error.status ?? error.message);
  const audit = (targetId: string) => store.sql<{ action: string; actor_user_id: string | null; data_json: unknown }>("select action, actor_user_id, data_json from security_audit_events where target_id = ? order by created_at", [targetId]);
  const events = (kind: string) => store.sql<{ payload_json: Record<string, unknown> }>("select payload_json from outbox_messages where topic = 'notification.event' and status = 'pending' and payload_json->>'kind' = ?", [kind]).then((rows) => rows.map((each) => each.payload_json));

  describe("the way from an address to a link", () => {
    it("finds the account, sends it a code, and links it once the code comes back", async () => {
      expect(await view(w.alice)).toMatchObject({ state: "not_linked", accountId: null, pendingId: null, how: "code_from_us", working: true });
      const { accountId, code: none } = await mine().startLink(w.alice, "slack", " alice@example.com ");
      expect(none).toBeNull();
      expect(await view(w.alice)).toMatchObject({ state: "finding", pendingId: accountId, pendingLabel: "alice@example.com" });
      expect(await deliver()).toMatchObject({ kind: "sent" });
      expect(await view(w.alice)).toMatchObject({ state: "code_sent", pendingId: accountId, pendingLabel: "Label of U-ALICE" });
      // The first line is what a locked phone shows.
      const [message] = inbox("U-ALICE"), code = codeIn(message);
      expect(message).toBe(`Link code from Agent Taskbay\nCode ${code} links this account to alice in Agent Taskbay at taskbay.test. If you did not ask for this, ignore it.`);
      expect(await live(w.alice), "nothing is linked by what was typed").toEqual([]);

      await mine().confirm(w.alice, accountId, code);
      expect(await live(w.alice)).toMatchObject([{ id: accountId, externalId: "U-ALICE", address: { conversation: "D-U-ALICE" }, label: "Label of U-ALICE", notify: "needs_me", pending: null, problem: null }]);
      expect(await view(w.alice)).toMatchObject({ state: "linked", accountId, pendingId: null, label: "Label of U-ALICE", notify: "needs_me" });
      expect(await audit(accountId)).toEqual([{ action: "channel.linked", actor_user_id: w.alice.userId, data_json: { channel: "slack", channelId: slack.id, externalId: "U-ALICE" } }]);
      expect(await events("channel.linked")).toEqual([{ kind: "channel.linked", subjectId: slack.id, toMembershipId: w.alice.membershipId }]);
    });

    it("says the same in a mail, whose title is all it has", async () => {
      const { accountId, code } = await asks(w.bob, "bob@example.com", "email");
      expect(inbox("bob@example.com", "email")).toEqual([`Code ${code.slice(0, 4)} ${code.slice(4)} links this address to bob in Agent Taskbay at taskbay.test. If you did not ask for this, ignore it.\nhttps://taskbay.test/settings`]);
      expect(await view(w.bob, "email")).toMatchObject({ state: "code_sent", domains: ["example.com"] });
      await mine().confirm(w.bob, accountId, `${code.slice(0, 4)}-${code.slice(4)}`);
      expect(await view(w.bob, "email")).toMatchObject({ state: "linked", label: "bob@example.com" });
      expect((await view(w.bob)).state, "each channel by itself").toBe("not_linked");
    });

    it("keeps a name among its words, however it is written", async () => {
      const dana = await w.person(`\u202eDana\n${"x".repeat(150)}`);
      await asks(dana, "shared@example.com");
      const [message] = inbox("U-SHARED");
      expect(message).toMatch(/links this account to \[U\+202E\]Dana x+… in Agent Taskbay at taskbay\.test\. If you did not ask for this, ignore it\.$/);
    });

    it("stores the code nowhere, and puts it into no log", async () => {
      const log = ["log", "info", "warn", "error"].map((name) => vi.spyOn(console, name as "log").mockImplementation(() => undefined));
      const { accountId, code } = await asks(w.alice, "alice@example.com");
      await refusal(mine().confirm(w.alice, accountId, wrong(code)));
      await mine().confirm(w.alice, accountId, code);
      const tables = (await store.sql<{ name: string }>("select table_name as name from information_schema.tables where table_schema = 'public'")).map(({ name }) => name);
      expect(tables).toContain("channel_deliveries");
      const readable = new RegExp(`${code}|${code.slice(0, 4)}[ -]${code.slice(4)}`);
      for (const table of tables) expect(JSON.stringify(await store.sql(`select * from "${table}"`)), table).not.toMatch(readable);
      expect(JSON.stringify(log.flatMap((spy) => spy.mock.calls))).not.toMatch(readable);
      log.forEach((spy) => spy.mockRestore());
    });
  });

  describe("a code", () => {
    it("is refused when it is wrong, too old, used or of somebody else", async () => {
      const { accountId, code } = await asks(w.alice, "alice@example.com");
      expect(await refusal(mine().confirm(w.alice, accountId, wrong(code)))).toBe(400);
      for (const nothing of ["", "1234", "123456789", "abcdefgh", null]) expect(await refusal(mine().confirm(w.alice, accountId, nothing)), String(nothing)).toBe(400);
      expect((await row(accountId))!.codeAttempts, "only a code that could have been right costs a try").toBe(1);
      for (const other of [w.bob, w.admin]) expect(await refusal(mine().confirm(other, accountId, code)), other.displayName).toBe(404);
      pass(15 * MINUTE + SECOND);
      expect(await refusal(mine().confirm(w.alice, accountId, code)), "after a quarter of an hour").toBe(409);
      expect(await view(w.alice), "the page asks for the address again").toMatchObject({ state: "not_linked", pendingId: null });

      const second = await asks(w.alice, "alice@example.com");
      expect(second.code).not.toBe(code);
      expect(await refusal(mine().confirm(w.alice, second.accountId, code)), "of the first time").toBe(400);
      pass(15 * MINUTE - 5 * SECOND);
      await mine().confirm(w.alice, second.accountId, second.code);
      expect(await refusal(mine().confirm(w.alice, second.accountId, second.code)), "a second time").toBe(404);
      await mine().unlink(w.alice, second.accountId);
      expect(await refusal(mine().confirm(w.alice, second.accountId, second.code)), "after the link ended").toBe(404);
      expect(await live(w.alice)).toEqual([]);
    });

    it("proves the account it was sent to and no other", async () => {
      const own = await asks(w.alice, "alice@example.com"), account = (await row(own.accountId))!, box = new VaultSecretBox();
      // Whoever changed what is stored beside a link that waits would have to send another code.
      for (const other of [{ ...account, pending: { ...account.pending!, externalId: "U-BOB" } }, { ...account, membershipId: w.bob.membershipId }, { ...account, id: randomUUID() }, { ...account, channelId: mail.id }, { ...account, codeSentAt: new Date(account.codeSentAt!.getTime() + 1) }])
        expect(linkCode(box, other)).not.toBe(own.code);
      pass(MINUTE);
      const { accountId } = await asks(w.alice, "bob@example.com");
      expect(await refusal(mine().confirm(w.alice, accountId, own.code))).toBe(400);
      expect(await refusal(mine().confirm(w.alice, own.accountId, own.code)), "the one before ended").toBe(404);
      expect(await live(w.alice)).toEqual([]);
    });

    it(`is for ${MAX_TRIES} tries in a day, however often somebody starts again, cancels or links in between`, async () => {
      const first = await asks(w.alice, "bob@example.com");
      for (let count = 0; count < 4; count++) expect(await refusal(mine().confirm(w.alice, first.accountId, wrong(first.code)))).toBe(400);
      pass(MINUTE);
      await mine().unlink(w.alice, await links(w.alice, "alice@example.com"));
      const third = await asks(w.alice, "bob@example.com"); // 1 + 4, 1 and 1: seven so far.
      await mine().unlink(w.alice, third.accountId);
      pass(MINUTE);
      const last = await asks(w.alice, "bob@example.com");
      expect([await refusal(mine().confirm(w.alice, last.accountId, wrong(last.code))), await refusal(mine().confirm(w.alice, last.accountId, wrong(last.code)))]).toEqual([400, 400]);
      expect(await refusal(mine().confirm(w.alice, last.accountId, wrong(last.code)))).toBe(429);
      expect(await refusal(mine().confirm(w.alice, last.accountId, last.code)), "the right one is too late now").toBe(429);
      expect((await view(w.alice)).state).toBe("locked");
      await mine().unlink(w.alice, last.accountId);
      expect(await refusal(mine().startLink(w.alice, "slack", "alice@example.com"))).toBe(429);
      expect(await view(w.alice)).toMatchObject({ state: "locked", pendingId: null });
      expect([(await view(w.alice, "email")).state, (await view(w.carol)).state], "another channel, and another person").toEqual(["not_linked", "not_linked"]);
      pass(24 * HOUR);
      expect((await view(w.alice)).state).toBe("not_linked");
      await links(w.alice, "alice@example.com");
    });

    it("counts every try of many at the same moment", async () => {
      const { accountId, code } = await asks(w.alice, "bob@example.com");
      const answers = await Promise.all(Array.from({ length: 40 }, () => refusal(mine().confirm(w.alice, accountId, wrong(code)))));
      expect(answers.filter((answer) => answer === 400).length).toBe(MAX_TRIES - 1);
      expect(answers.filter((answer) => answer === 429).length).toBe(40 - (MAX_TRIES - 1));
      expect((await row(accountId))!.codeAttempts).toBe(MAX_TRIES);
      expect(await refusal(mine().confirm(w.alice, accountId, code))).toBe(429);
    });
  });

  describe("messages to strangers", () => {
    it("are a code a minute and ten a day at most, whether or not somebody was found", async () => {
      await asks(w.alice, "stranger0@example.com");
      expect(await refusal(mine().startLink(w.alice, "slack", "stranger1@example.com"))).toBe(429);
      pass(MINUTE);
      for (const typed of ["nobody@example.com", "nothing at all"]) { await asks(w.alice, typed); expect(await view(w.alice), "a typing mistake costs no minute").toMatchObject({ state: "problem", problem: "nobody_found", pendingLabel: typed }); }
      for (let one = 1; one < 12; one++) { await refusal(asks(w.alice, `stranger${one}@example.com`)); pass(MINUTE); }
      expect(fakes.slack.platform.messages().length).toBe(MAX_TRIES - 2);
    });

    it("go to one account three times an hour at most, whoever asks", async () => {
      const people = [w.alice, w.bob, w.carol, w.admin];
      for (const who of people) await mine().startLink(who, "slack", "shared@example.com");
      expect([await deliver(), await deliver(), await deliver()].map((answer) => answer?.kind)).toEqual(["sent", "sent", "sent"]);
      expect(await deliver()).toEqual({ kind: "unreachable", code: "too_many_codes" });
      expect(inbox("U-SHARED").length).toBe(3);
      expect((await Promise.all(people.map(async (who) => (await view(who)).problem))).filter(Boolean)).toEqual(["too_many_codes"]);
    });

    it("are not sent for one link after another that nobody waited for", async () => {
      for (const typed of ["stranger1@example.com", "stranger2@example.com", "alice@example.com"]) await mine().startLink(w.alice, "slack", typed);
      while (await work(({ channels }) => channels.counts(w.org, clock.now())).then((counts) => counts.get(slack.id)!.waiting)) await deliver();
      expect(fakes.slack.platform.messages().map(({ ref }) => ref.conversation)).toEqual(["D-U-ALICE"]);
    });

    it("are not there for a channel that is not connected or does not work", async () => {
      for (const [state, text] of [["off", "Slack is not connected. An administrator can add it."], ["closing", "Slack is not connected. An administrator can add it."], ["broken", "Slack does not work at the moment. Try again later."], ["waiting", "Slack does not work at the moment. Try again later."]] as Array<[ChannelState, string]>) {
        await store.sql("update channels set state = ? where id = ?", [state, slack.id]);
        await expect(mine().startLink(w.alice, "slack", "alice@example.com"), state).rejects.toMatchObject({ status: 409, message: text });
      }
      await store.sql("update channels set state = 'on'");
      await expect(mine({ ...ALLOWED, slack: false }).startLink(w.alice, "slack", "alice@example.com")).rejects.toMatchObject({ status: 409 });
      await expect(mine().startLink(w.alice, "teams", "alice")).rejects.toMatchObject({ status: 409 });
      for (const typed of ["", "  ", "a\nb", "x".repeat(321)]) expect(await refusal(mine().startLink(w.alice, "slack", typed))).toBe(400);
      expect((await view(w.alice)).state, "none of these was a try").toBe("not_linked");
      expect(await store.sql("select id from channel_accounts")).toEqual([]);
    });
  });

  describe("sending a code", () => {
    const delivery = async (who: PersonActor, typed = "alice@example.com") => {
      const { accountId } = await mine().startLink(who, "slack", typed), [taken] = await work(({ channels }) => channels.claim("slack", "worker", clock.now(), new Date(clock.now().getTime() + MINUTE), { pace: fakes.slack.adapter.pace, notices: 1 }));
      const opened = await openChannel(slack, wiring());
      return { accountId, taken: taken as DeliveryRecord, send: (adapter: ChannelAdapter = fakes.slack.adapter, over: Partial<ReturnType<typeof wiring>> = {}) => { if (typeof opened === "string") throw new Error(opened); return sendCode({ ...wiring(), ...over }, adapter, opened, taken!, still); } };
    };
    const quiet = async <T>(run: () => Promise<T>) => { const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined); try { return await run(); } finally { warn.mockRestore(); } };

    it("says that nothing was sent while the account is only being looked for", () => quiet(async () => {
      const { accountId, send } = await delivery(w.alice);
      for (const [fault, answer] of [["server-error", { kind: "retry", code: "no_answer", mayHaveArrived: false }], ["not-connected", { kind: "retry", code: "not_connected", mayHaveArrived: false }], ["wait", { kind: "later" }], ["login-refused", { kind: "broken", code: "login_refused" }],
        ["message-refused", { kind: "unreachable", code: "person_gone" }], ["conversation-gone", { kind: "unreachable", code: "person_gone" }]] as const) {
        fakes.slack.platform.fail(fault);
        expect(await send(), fault).toMatchObject(answer);
      }
      expect(await row(accountId)).toMatchObject({ codeSentAt: null, pending: { typed: "alice@example.com" } });
      expect(await send()).toMatchObject({ kind: "sent" });
    }));

    it("repeats the same code when the first message may have arrived, and counts it once for the account", () => quiet(async () => {
      const limit = vi.fn(async () => undefined), { accountId, send } = await delivery(w.alice), { adapter, platform } = fakes.slack;
      const lost: ChannelAdapter = { ...adapter, notify: async (...call) => { await adapter.notify(...call); return { kind: "retry", code: "no_answer", mayHaveArrived: true }; } };
      expect(await send(lost, { limitCodes: limit })).toMatchObject({ kind: "retry", mayHaveArrived: true });
      pass(4 * MINUTE);
      await send(adapter, { limitCodes: limit });
      const [first, second] = platform.messages().map(({ text }) => codeIn(text));
      expect(second).toBe(first);
      // It is for a quarter of an hour from the first message, so a much later one gets its own.
      pass(2 * MINUTE);
      await send(adapter, { limitCodes: limit });
      expect(codeIn(platform.messages()[2]!.text)).not.toBe(first);
      expect(limit).toHaveBeenCalledTimes(1);
      await mine().confirm(w.alice, accountId, codeIn(platform.messages()[2]!.text));
    }));

    it("asks nobody for a code that did not go out, and ends with a message that was refused", () => quiet(async () => {
      const { accountId, send } = await delivery(w.alice), ids: string[] = [], { adapter } = fakes.slack;
      const answering = (answer: Sent): ChannelAdapter => ({ ...adapter, notify: async (_open, _address, [notice]) => { ids.push(notice!.id); return answer; } });
      for (const answer of [{ kind: "later", afterMs: 5000 }, { kind: "retry", code: "not_connected", mayHaveArrived: false }, { kind: "broken", code: "posting_forbidden", checkShows: false }] as const) {
        expect(await send(answering(answer))).toEqual(answer);
        expect((await view(w.alice)).state, answer.kind).toBe("finding");
      }
      expect(await send(answering({ kind: "refused", code: "message_refused" }))).toEqual({ kind: "unreachable", code: "message_refused" });
      expect(await send(answering({ kind: "moved" })), "the conversation was opened a moment ago").toEqual({ kind: "unreachable", code: "person_gone" });
      expect((await row(accountId))!.codeSentAt).toBeNull();
      // Mail servers drop a second mail with the ID of the first, so another code has another one.
      await send(answering({ kind: "sent", message: null })); await send(answering({ kind: "sent", message: null }));
      expect(ids.at(-1)).toBe(ids.at(-2)); expect(new Set(ids).size).toBe(ids.length - 1);
    }));

    it("sends nothing once the link ended or its person left, also in the last moment", async () => {
      const ends = await delivery(w.alice);
      const during = (then: () => Promise<unknown>): ChannelAdapter => ({ ...fakes.slack.adapter, locate: async (...call) => { const found = await fakes.slack.adapter.locate(...call); await then(); return found; } });
      expect(await ends.send(during(() => mine().unlink(w.alice, ends.accountId)))).toEqual({ kind: "later", afterMs: 1000 });
      expect(await ends.send()).toEqual({ kind: "later", afterMs: 1000 });
      const leaves = await delivery(w.bob, "bob@example.com");
      // Turned off on the server and not by an administrator, so the link is still there. That ends the message too, instead of asking Slack every second.
      expect(await leaves.send(during(() => w.enabled(w.bob, false)))).toEqual({ kind: "unreachable", code: "person_gone" });
      const before = fakes.slack.platform.calls();
      expect([await leaves.send(), fakes.slack.platform.calls() - before]).toEqual([{ kind: "unreachable", code: "person_gone" }, 0]);
      expect(fakes.slack.platform.messages()).toEqual([]);
    });

    it("passes on a fault of ours", async () => {
      const { send } = await delivery(w.alice);
      await expect(send(undefined, { limitCodes: async () => { throw new Error("database away"); } })).rejects.toThrow("database away");
      expect(await send(undefined, { limitCodes: async () => { throw new RateLimitError(); } })).toEqual({ kind: "unreachable", code: "too_many_codes" });
    });
  });

  describe("one account and two people", () => {
    it("ends with one link when both prove it at the same moment, and the code of the other is used up", async () => {
      for (let round = 0; round < 15; round++) {
        const [one, two] = [await asks(w.alice, "shared@example.com"), await asks(w.bob, "shared@example.com")];
        const answers = await Promise.all([refusal(mine().confirm(w.alice, one.accountId, one.code)), refusal(mine().confirm(w.bob, two.accountId, two.code))]);
        expect([...answers].sort(), `round ${round}`).toEqual([409, "fine"]);
        const [winner, loser, theirs] = answers[0] === "fine" ? [w.alice, w.bob, two] as const : [w.bob, w.alice, one] as const;
        expect([(await live(winner)).length, (await live(loser)).length]).toEqual([1, 0]);
        await mine().unlink(winner, (await live(winner))[0]!.id);
        expect(await refusal(mine().confirm(loser, theirs.accountId, theirs.code)), "also after the account is free again").toBe(404);
        await store.sql("delete from channel_deliveries"); await store.sql("delete from channel_accounts"); await store.sql("delete from security_rate_buckets");
      }
    });

    it("says to whoever proved it that somebody else has it", async () => {
      await links(w.alice, "shared@example.com");
      const { accountId, code } = await asks(w.bob, "shared@example.com");
      await expect(mine().confirm(w.bob, accountId, code)).rejects.toMatchObject({ status: 409, message: "This Slack account is already linked to someone else in Taskbay." });
      expect([(await live(w.alice)).length, (await live(w.bob)).length]).toEqual([1, 0]);
      expect(await audit(accountId)).toEqual([]);
    });

    it("links another account of the same person in the place of the first, with the same choice", async () => {
      const first = await links(w.alice, "alice@example.com");
      await mine().choose(w.alice, { accountId: first, notify: "all" });
      const { accountId, code } = await asks(w.alice, "shared@example.com");
      expect(await view(w.alice), "the first one works until then").toMatchObject({ accountId: first, pendingId: accountId, state: "code_sent", label: "Label of U-ALICE", pendingLabel: "Label of U-SHARED" });
      await mine().confirm(w.alice, accountId, code);
      expect(await live(w.alice)).toMatchObject([{ id: accountId, externalId: "U-SHARED", notify: "all" }]);
      expect(await row(first)).toMatchObject({ state: "ended", externalId: null, address: null, label: null });
      expect((await audit(accountId))[0]!.data_json).toMatchObject({ externalId: "U-SHARED", previousExternalId: "U-ALICE" });
    });
  });

  describe("somebody who leaves", () => {
    it("loses every link at once, their cards lose text and buttons, and nothing comes back with them", async () => {
      const link = await links(w.bob, "bob@example.com"), address = await links(w.bob, "bob@example.com", "email"), waiting = await asks(w.carol, "carol@example.com");
      await store.sql("update agents set share_action = 'stated'");
      const id = `leaving-${randomUUID()}`; await w.send(w.alice, "start"); await w.run(asking(id, "Refund order 1234", { risk: "low" }));
      const request = (await w.latest(id))!;
      await work(({ channels }) => channels.plan([store.card({ channelId: slack.id, accountId: link }, request.id)], clock.now()));
      pass(2 * SECOND);
      const [card] = await work(({ channels }) => channels.claim("slack", "worker", clock.now(), new Date(clock.now().getTime() + MINUTE), { pace: fakes.slack.adapter.pace, notices: 1 }));
      await work(({ channels }) => channels.settle("worker", card!, { row: { status: "sent", message: { conversation: "D-U-BOB", message: "1" } } }, clock.now()));
      const shows = async () => cardView((await work((ports) => ports.cardFacts(card!, new Date())))!, { shows: () => true, origin: "https://taskbay.test", now: new Date() });
      expect(await shows()).toMatchObject({ title: "Refund order 1234", decide: expect.any(Array) });

      const people = peopleService({ orm: w.orm });
      await people.deactivate(w.admin, w.org, w.bob.membershipId); await people.deactivate(w.admin, w.org, w.carol.membershipId);
      expect(await live(w.bob)).toEqual([]);
      expect(await Promise.all([link, address, waiting.accountId].map(async (each) => (await row(each))!.state))).toEqual(["ended", "ended", "ended"]);
      expect(await shows()).toMatchObject({ title: "", decide: null, note: "This is no longer shown here. Open Agent Taskbay." });
      expect(await store.sql("select status, wanted from channel_deliveries where id = ?", [card!.id]), "the card is sent again").toEqual([{ status: "pending", wanted: 2 }]);
      expect(await audit(link)).toMatchObject([{ action: "channel.linked" }, { action: "channel.unlinked", actor_user_id: w.admin.userId, data_json: { channel: "slack", channelId: slack.id, externalId: "U-BOB", membershipId: w.bob.membershipId } }]);
      expect(await audit(waiting.accountId), "a link that only waited is nothing to record").toEqual([]);

      await people.reactivate(w.admin, w.org, w.bob.membershipId); await people.reactivate(w.admin, w.org, w.carol.membershipId);
      expect([await live(w.bob), (await view(w.bob)).state, await refusal(mine().confirm(w.carol, waiting.accountId, waiting.code))]).toEqual([[], "not_linked", 404]);
      await links(w.bob, "bob@example.com");
      expect(await live(w.bob), "a new link has none of the old cards").toMatchObject([{ id: expect.not.stringMatching(link), externalId: "U-BOB" }]);
      expect(await shows()).toMatchObject({ decide: null });
    });

    it("has no link, whatever happens first when they type the code while they are deactivated", async () => {
      const people = peopleService({ orm: w.orm }), seen = new Set<unknown>();
      for (let round = 0; round < 30; round++) {
        const { accountId, code } = await asks(w.bob, "bob@example.com");
        const [answer] = await Promise.all([refusal(mine().confirm(w.bob, accountId, code)), people.deactivate(w.admin, w.org, w.bob.membershipId)]);
        seen.add(answer);
        expect([await live(w.bob), (await row(accountId))!.state], `round ${round}: ${String(answer)}`).toEqual([[], "ended"]);
        await people.reactivate(w.admin, w.org, w.bob.membershipId);
        await store.sql("delete from channel_deliveries"); await store.sql("delete from channel_accounts"); await store.sql("delete from security_rate_buckets");
      }
      expect([...seen].every((answer) => ["fine", 401, 404].includes(answer as string))).toBe(true);
    });

    it("is known to whoever waits for the channels, and a link made in that time is known to whoever deactivates", async () => {
      const waiting = () => pause(300), turn = (enabled: boolean) => "update memberships set enabled = " + enabled + " where id = ?";
      // They ask for a code, and are gone before it is their turn.
      const asked = await store.run(async (channels, em) => {
        await channels.lockChannel(w.org, "slack");
        const attempt = refusal(mine().startLink(w.bob, "slack", "bob@example.com")); await waiting();
        await em.getConnection().execute(turn(false), [w.bob.membershipId], "all", em.getTransactionContext());
        return { attempt };
      });
      expect([await asked.attempt, (await store.sql("select id from channel_accounts")).length]).toEqual([401, 0]);
      await w.enabled(w.bob, true);
      // Somebody deactivates them, and another tab has a new link by the time it is that one's turn.
      const left = await store.run(async (channels) => {
        await channels.lockChannel(w.org, "slack");
        const attempt = refusal(peopleService({ orm: w.orm }).deactivate(w.admin, w.org, w.bob.membershipId)); await waiting();
        const account = store.newAccount(slack.id, w.bob.membershipId); await channels.saveAccount(account);
        await channels.link(account.id, { externalId: "U-BOB", address: { conversation: "D-U-BOB" }, label: "Bob" }, clock.now());
        return { attempt, id: account.id };
      });
      expect(await left.attempt).toBe("fine");
      expect([await live(w.bob), (await audit(left.id)).map(({ action }) => action)]).toEqual([[], ["channel.unlinked"]]);
    });

    it("can neither read nor change anything with a request that was on its way", async () => {
      const link = await links(w.bob, "bob@example.com");
      await w.enabled(w.bob, false);
      for (const attempt of [() => mine().read(w.bob), () => mine().startLink(w.bob, "slack", "bob@example.com"), () => mine().confirm(w.bob, link, "12345678"), () => mine().unlink(w.bob, link), () => mine().choose(w.bob, { accountId: link, notify: "all" }),
        () => mine().choose(w.bob, { quietHours: null }), () => mine().test(w.bob, link)]) expect(await refusal(attempt())).toBe(401);
    });
  });

  describe("an administrator", () => {
    it("sees the links of everybody and ends them, and can neither make, use nor change one", async () => {
      const bobs = await links(w.bob, "bob@example.com"), waiting = await asks(w.carol, "carol@example.com");
      vi.stubEnv("A2A_AUTH_MODE", "development");
      expect((await readAccessAdministration(w.admin, { orm: w.orm })).links).toEqual([{ id: bobs, membershipId: w.bob.membershipId, channel: "slack", label: "Label of U-BOB" }]);
      expect((await view(w.admin)).state, "their own page shows their own").toBe("not_linked");
      for (const attempt of [() => mine().confirm(w.admin, waiting.accountId, waiting.code), () => mine().choose(w.admin, { accountId: bobs, notify: "off" }), () => mine().test(w.admin, bobs)]) expect(await refusal(attempt())).toBe(404);
      for (const other of [w.alice, w.carol]) expect(await refusal(mine().unlink(other, bobs)), "nobody else").toBe(404);
      await mine().unlink(w.admin, bobs);
      expect(await live(w.bob)).toEqual([]);
      expect((await audit(bobs)).at(-1)).toMatchObject({ action: "channel.unlinked", actor_user_id: w.admin.userId, data_json: { membershipId: w.bob.membershipId, externalId: "U-BOB" } });
      await mine().unlink(w.admin, bobs);
      expect((await audit(bobs)).length, "a second time changes nothing").toBe(2);
    });
  });

  describe("choices", () => {
    it("keeps what somebody wants to get, for their own link only", async () => {
      const link = await links(w.alice, "alice@example.com");
      await mine().choose(w.alice, { accountId: link, notify: "off" });
      expect(await view(w.alice)).toMatchObject({ state: "linked", notify: "off" });
      expect(await refusal(mine().choose(w.bob, { accountId: link, notify: "all" }))).toBe(404);
      await mine().unlink(w.alice, link);
      expect(await refusal(mine().choose(w.alice, { accountId: link, notify: "all" }))).toBe(404);
      expect((await audit(link)).at(-1)!.data_json, "one's own link needs no name").toEqual({ channel: "slack", channelId: slack.id, externalId: "U-ALICE" });
      await links(w.alice, "alice@example.com");
      expect((await view(w.alice)).notify, "as it was before").toBe("off");
    });

    it("keeps quiet hours that this server can work with", async () => {
      const quiet = { from: "22:00", to: "07:00", timeZone: "Europe/Berlin" };
      await mine().choose(w.alice, { quietHours: quiet });
      expect([(await mine().read(w.alice)).quietHours, (await mine().read(w.bob)).quietHours]).toEqual([quiet, null]);
      for (const wrong of [{ ...quiet, timeZone: "Europe/Atlantis" }, { ...quiet, timeZone: "" }, { ...quiet, from: "24:00" }, { ...quiet, to: "7:00" }, { ...quiet, to: "22:00" }]) expect(await refusal(mine().choose(w.alice, { quietHours: wrong })), JSON.stringify(wrong)).toBe(400);
      expect((await mine().read(w.alice)).quietHours).toEqual(quiet);
      await mine().choose(w.alice, { quietHours: null });
      expect((await mine().read(w.alice)).quietHours).toBeNull();
    });

    it("sends a test to one link, once a minute", async () => {
      const link = await links(w.alice, "alice@example.com");
      await mine().test(w.alice, link);
      expect(await events("test")).toEqual([{ kind: "test", actorUserId: w.alice.userId, toMembershipId: w.alice.membershipId, detail: link }]);
      await expect(mine().test(w.alice, link)).rejects.toMatchObject({ status: 429, message: "You just asked for a test. Wait a minute before you ask for another one." });
      expect((await events("test")).length).toBe(1);
      await store.sql("delete from security_rate_buckets"); await store.sql("update channels set state = 'broken'");
      await expect(mine().test(w.alice, link)).rejects.toMatchObject({ status: 409 });
    });
  });

  describe("what a request may say", () => {
    it("names a channel, a link and a choice, and never another person", () => {
      const takes = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success, id = randomUUID();
      expect([takes(startLinkSchema, { kind: "slack", typed: "x" }), takes(startLinkSchema, { kind: "webhook", typed: "x" }), takes(startLinkSchema, { kind: "slack", typed: "x", membershipId: id })]).toEqual([true, false, false]);
      expect([takes(confirmLinkSchema, { code: "1234 5678" }), takes(confirmLinkSchema, {}), takes(confirmLinkSchema, { code: 12345678 }), takes(confirmLinkSchema, { code: "1".repeat(101) })]).toEqual([true, true, false, false]);
      expect([takes(myChoiceSchema, { accountId: id, notify: "off" }), takes(myChoiceSchema, { quietHours: null }), takes(myChoiceSchema, { accountId: id, notify: "off", quietHours: null }), takes(myChoiceSchema, { accountId: "x", notify: "off" }), takes(myChoiceSchema, { accountId: id, notify: "loud" })]).toEqual([true, true, false, false, false]);
      expect(parseLinkId(id)).toBe(id);
      expect(() => parseLinkId("1' or true")).toThrow(expect.objectContaining({ status: 404 }));
    });
  });

  describe("what the page shows", () => {
    it("is nothing without a channel that the operator allows", async () => {
      expect(await mine({ ...ALLOWED, slack: false, emailHosts: [], webhook: true }).read(w.alice)).toEqual({ anyAllowed: false, channels: [], quietHours: null });
      await store.sql("update channels set state = 'off'");
      expect(await mine().read(w.alice)).toEqual({ anyAllowed: true, channels: [], quietHours: null });
    });

    it("is a link that can be removed for as long as it is there, also when its channel is off", async () => {
      const link = await links(w.alice, "alice@example.com");
      for (const state of ["waiting", "broken", "checking", "closing", "off"]) {
        await store.sql("update channels set state = ? where id = ?", [state, slack.id]);
        expect(await view(w.alice), state).toMatchObject({ accountId: link, state: "linked", working: false });
      }
      expect(await view(w.bob)).toBeUndefined();
      await mine().unlink(w.alice, link);
      expect(await view(w.alice)).toBeUndefined();
    });

    it("says that a code could not be sent in time, and forgets that after a day", async () => {
      const { accountId } = await mine().startLink(w.alice, "slack", "alice@example.com");
      pass(14 * MINUTE);
      expect((await view(w.alice)).state).toBe("finding");
      pass(2 * MINUTE);
      expect(await view(w.alice)).toMatchObject({ state: "problem", problem: "gave_up", pendingId: accountId, pendingLabel: "alice@example.com" });
      pass(24 * HOUR);
      expect(await view(w.alice)).toMatchObject({ state: "not_linked", problem: null, pendingId: null });
    });

    it("says what is wrong with a link that works no more", async () => {
      const link = await links(w.alice, "alice@example.com");
      await store.sql("update channel_accounts set problem = 'person_gone' where id = ?", [link]);
      expect(await view(w.alice)).toMatchObject({ state: "problem", problem: "person_gone", accountId: link, pendingId: null });
    });
  });
});
