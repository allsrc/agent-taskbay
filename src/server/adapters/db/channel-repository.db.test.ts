import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { ChannelRepository, Settlement } from "../../application/ports/channels";
import type { ChannelRecord, DeliveryRecord } from "../../domain/channel-model";
import { onEachDatabase, pause, type ApprovalWorld } from "./approvals.test.support";
import { channelStore } from "./channels.test.support";

const PACE = { pace: { postMs: 250, updateMs: 1300 }, notices: 1 };
const DAY = 86_400_000;

onEachDatabase("the channel repository", (open, postgres) => {
  let world: ApprovalWorld, close: () => Promise<void>, store: ReturnType<typeof channelStore>;
  let slack: ChannelRecord, alice: string, bob: string;
  let start = 0;
  /** Seconds after the start of a test. */
  const at = (seconds: number) => new Date(start + seconds * 1000);
  beforeAll(async () => { ({ world, close } = await open()); store = channelStore(world.orm, world.org); }, 120_000);
  afterAll(() => close());
  beforeEach(async () => {
    await store.sql("delete from channel_deliveries"); await store.sql("delete from channel_accounts"); await store.sql("delete from channels");
    start = Date.now();
    slack = await store.channel("slack");
    alice = await store.linked(slack.id, world.alice.membershipId, "UA");
    bob = await store.linked(slack.id, world.bob.membershipId, "UB");
  });
  const plan = (accountId: string, requestId: string, over: Parameters<typeof store.card>[2] = {}) => store.run((channels) => channels.plan([store.card({ channelId: slack.id, accountId }, requestId, { availableAt: at(0), giveUpAt: at(3600), ...over })], at(0)));
  const claim = async (seconds: number, owner = "worker", options = PACE) => (await store.run((channels) => channels.claim("slack", owner, at(seconds), at(seconds + 60), options)));
  const settle = (delivery: DeliveryRecord, row: Settlement["row"], seconds: number, more: Omit<Settlement, "row"> = {}, owner = "worker") => store.run((channels) => channels.settle(owner, delivery, { row, ...more }, at(seconds)));
  const row = async (accountId: string, requestId: string) => (await store.sql<{ id: string; status: string; wanted: number; priority: number; attempts: number; shown: string | null; messages_json: unknown[]; error_code: string | null; reply: string | null }>(
    "select * from channel_deliveries where account_id = ? and request_id = ? order by revision limit 1", [accountId, requestId]))[0]!;
  /** A card that is on the platform. */
  const posted = async (accountId: string, requestId: string, seconds = 0) => {
    await plan(accountId, requestId, { availableAt: at(seconds) });
    const [taken] = await claim(seconds);
    await settle(taken!, { status: "sent", shown: "digest", message: { conversation: "D", message: taken!.id } }, seconds);
    return taken!;
  };
  const refused = (work: Promise<unknown>) => work.then(() => "accepted", () => "refused");

  it("keeps the rules of the links in the database itself", async () => {
    const add = (membershipId: string, over: Parameters<typeof store.newAccount>[2]) => refused(store.run((channels) => channels.saveAccount(store.newAccount(slack.id, membershipId, over))));
    const linkedAs = (externalId: string | null) => ({ state: "linked" as const, externalId });
    expect(await add(world.alice.membershipId, linkedAs("UX")), "a second link of one person").toBe("refused");
    expect(await add(world.carol.membershipId, linkedAs("UA")), "one outside account for two people").toBe("refused");
    expect([await add(world.alice.membershipId, {}), await add(world.alice.membershipId, {})], "one pending link beside the present one").toEqual(["accepted", "refused"]);
    expect(await add(world.carol.membershipId, { externalId: "UQ" }), "a pending link that claims an account").toBe("refused");
    expect(await add(world.carol.membershipId, linkedAs(null)), "a link without an account").toBe("refused");
    expect([await add(world.bob.membershipId, { state: "ended" }), await add(world.bob.membershipId, { state: "ended" })], "ended ones add up").toEqual(["accepted", "accepted"]);
  });

  it("refuses settings that somebody else saved first, and a second channel of one kind", async () => {
    const changed = await store.run((channels) => channels.save({ ...slack, config: { a: 1 }, secret: { ciphertext: "c", keyId: "k" } }));
    expect(changed).toMatchObject({ id: slack.id, version: 2, config: { a: 1 }, secret: { ciphertext: "c", keyId: "k" } });
    expect(await store.run((channels) => channels.save({ ...slack, config: { a: 2 } }))).toBeUndefined();
    expect(await store.run((channels) => channels.save(store.newChannel("slack")))).toBeUndefined();
  });

  it("ignores what a worker learned about older settings, or in another state", async () => {
    const set = (version: number, from: ChannelRecord["state"][]) => store.run((channels) => channels.setState({ id: slack.id, version }, from, "broken", { problem: "token", failures: 2, checkAt: at(300), found: { team: `T${version}` } }));
    await store.run((channels) => channels.save({ ...slack, config: { a: 1 } }));
    expect([await set(1, ["on"]), await set(2, ["waiting"]), await set(2, ["on"])]).toEqual([false, false, true]);
    expect(await store.run((channels) => channels.findById(slack.id))).toMatchObject({ state: "broken", problem: "token", failures: 2, version: 2, config: { a: 1, team: "T2" } });
  });
  it("adds what a check found to what an administrator typed", async () => {
    const found = (names: Record<string, string>) => store.run((channels) => channels.setState(slack, ["on"], "on", { checkedAt: at(1), found: names }));
    await store.sql("update channels set config_json = ?::jsonb", [JSON.stringify({ receive: "connection", publicOrigin: "https://hooks.example.com" })]);
    await found({ teamId: "T1", teamName: "Old name" }); await found({ teamId: "T1", teamName: "New \u0000 name" });
    expect((await store.run((channels) => channels.findById(slack.id)))?.config).toEqual({ receive: "connection", publicOrigin: "https://hooks.example.com", teamId: "T1", teamName: "New \uFFFD name" });
  });
  it("lists the channels of every organization", async () => {
    const email = await store.channel("email", { state: "off" });
    expect((await store.run((channels) => channels.all())).map(({ id }) => id)).toEqual([slack.id, email.id].sort());
  });

  it("gives a check to one worker, and notes a request at most once a minute", async () => {
    await store.sql("update channels set check_at = ?, heard_at = null", [at(0)]);
    const due = (seconds: number) => store.run(async (channels) => Boolean(await channels.claimCheck(["slack", "email"], at(seconds), at(seconds + 60))));
    expect([await due(-1), await due(0), await due(1), await due(61)]).toEqual([false, true, false, true]);
    expect(await store.run((channels) => channels.claimCheck(["email"], at(500), at(560)))).toBeUndefined();
    for (const [seconds, noted] of [[0, 0], [30, 0], [90, 90]]) { await store.run((channels) => channels.heard(slack.id, at(seconds!))); expect((await store.run((channels) => channels.findById(slack.id)))?.heardAt).toEqual(at(noted!)); }
  });

  it("lets one worker listen for a channel without an address, and stops it when the settings change", async () => {
    const listen = (owner: string, seconds: number) => store.run((channels) => channels.claimListener("slack", owner, at(seconds), at(seconds + 30)));
    const hold = (owner: string, connected: boolean, seconds: number, version = 2) => store.run((channels) => channels.holdListener({ id: slack.id, version }, owner, connected, at(seconds), at(seconds + 30)));
    expect(await listen("a", 0), "the platform calls an address").toBeUndefined();
    await store.run((channels) => channels.save({ ...slack, config: { receive: "connection" } }));
    expect([(await listen("a", 0))?.id, await listen("b", 10)]).toEqual([slack.id, undefined]);
    expect([await hold("b", true, 11), await hold("a", true, 11), await hold("a", true, 20)]).toEqual([false, true, true]);
    expect(await store.run((channels) => channels.findById(slack.id))).toMatchObject({ listeningSince: at(11), listenerUntil: at(50), version: 2 });
    await hold("a", false, 25);
    expect((await store.run((channels) => channels.findById(slack.id)))?.listeningSince).toBeNull();
    expect((await listen("b", 56))?.id, "a worker that went away").toBe(slack.id);
    expect(await hold("a", true, 57)).toBe(false);
    await store.run((channels) => channels.releaseListener(slack.id, "a"));
    expect(await listen("c", 58), "only the holder can release it").toBeUndefined();
    await store.run((channels) => channels.releaseListener(slack.id, "b"));
    expect((await listen("c", 59))?.id).toBe(slack.id);
    await store.run(async (channels) => { await channels.save({ ...(await channels.findById(slack.id))!, config: { receive: "connection", a: 1 } }); });
    expect(await hold("c", true, 60)).toBe(false);
  });

  it("adds one card per link, request and version, and wakes one that was held back", async () => {
    const request = randomUUID();
    expect([(await plan(alice, request)).size, [...await plan(alice, request)], (await plan(bob, request, { waits: "quiet_hours" })).size]).toEqual([0, [alice], 0]);
    expect((await row(bob, request)).error_code).toBe("quiet_hours");
    await store.sql("update channel_deliveries set status = 'skipped' where account_id = ?", [alice]);
    expect([(await plan(alice, request)).size, (await row(alice, request)).status]).toEqual([0, "pending"]);
    expect((await plan(alice, request, { revision: 2 })).size, "a new version is a new card").toBe(0);
  });

  // Only PostgreSQL runs transactions side by side. It ends one of two that wait for each other.
  /** Keeps rows locked for somebody else, until the function it gives is called. */
  const hold = (from: string, ids: string[]) => new Promise<() => Promise<void>>((held) => {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const done = store.run(async (_channels, em) => { await em.getConnection().execute(`select id from ${from} where id in (${ids.map(() => "?").join(", ")}) for update`, ids, "all", em.getTransactionContext()); held(async () => { end(); await done; }); await ended; });
  });
  /** When as many transactions as that wait for a lock. */
  const blocked = async () => (await store.sql("select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()")).length;
  const waiting = async (count: number) => { while (await blocked() < count) await pause(); return "waits" as const; };
  /** What came of it, or that it waits for somebody. */
  const orWaits = async <T>(work: Promise<T>) => { let done = false; void work.catch(() => undefined).then(() => { done = true; }); while (!done) { if (await blocked()) return "waits" as const; await pause(); } return work; };
  it.runIf(postgres)("waits for every channel of the organization before it locks a link or a message", async () => {
    const request = randomUUID(), other = await store.channel("email"), taken = await posted(alice, request), pending = store.newAccount(slack.id, world.carol.membershipId);
    await store.run((channels) => channels.saveAccount(pending));
    const calls: Partial<Record<keyof ChannelRepository, (channels: ChannelRepository) => Promise<unknown>>> = {
      save: (channels) => channels.save({ ...slack, config: { a: 1 } }), setState: (channels) => channels.setState(slack, ["on"], "broken", {}), withdraw: (channels) => channels.withdraw(slack.id, at(1)), forget: (channels) => channels.forget(slack.id, at(1)),
      lockAccount: (channels) => channels.lockAccount(world.org, alice), saveAccount: (channels) => channels.saveAccount(pending), link: (channels) => channels.link(pending.id, { externalId: "UC", address: null, label: "" }, at(1)), endLinks: (channels) => channels.endLinks([alice], at(1)),
      plan: (channels) => channels.plan([store.card({ channelId: slack.id, accountId: bob }, request)], at(1)), refreshRequest: (channels) => channels.refreshRequest(world.org, request, at(1)), refreshAccounts: (channels) => channels.refreshAccounts([alice], at(1)),
      refresh: (channels) => channels.refresh(taken.id, at(1)), settle: (channels) => channels.settle("worker", taken, { row: { status: "sent" } }, at(1)), answered: (channels) => channels.answered(taken.id, "late", null, at(1)) };
    const seen: Record<string, unknown> = {};
    for (const [name, call] of Object.entries(calls)) {
      const release = await hold("channels", [other.id]);
      const ran = store.run(async (channels) => { await call(channels); throw new Error("Nothing of this is kept."); }).catch(() => "did not wait" as const);
      // What nobody else has locked, while it waits.
      seen[name] = [await Promise.race([ran, waiting(1)]), (await store.sql("select id from channel_accounts for update skip locked")).length, (await store.sql("select id from channel_deliveries for update skip locked")).length];
      await release(); await ran;
    }
    expect(seen).toEqual(Object.fromEntries(Object.keys(calls).map((name) => [name, ["waits", 3, 1]])));
  });
  it.runIf(postgres)("is not stopped by cards that are added while a channel is turned off", async () => {
    // Somebody else's card makes turning off wait, and meanwhile a request gets two cards and is refreshed. Locking the cards by ID does not help: they are added between two statements.
    const [old, open, request] = [randomUUID(), (await world.start(world.alice, `added-${randomUUID()}`))!.id, (await world.start(world.alice, `added-${randomUUID()}`))!.id];
    const id = (place: number) => `${place}0000000-0000-4000-8000-000000000000`;
    const add = async (place: number, accountId: string, requestId: string, out: boolean) => { await plan(accountId, requestId);
      await store.sql("update channel_deliveries set id = ?, messages_json = ?::jsonb where account_id = ? and request_id = ?", [id(place), out ? '[{"conversation":"D","message":"1"}]' : "[]", accountId, requestId]); };
    await add(4, alice, old, false); await add(1, alice, open, true); await add(2, alice, request, true); await add(3, bob, request, false);
    const added = await store.sql("delete from channel_deliveries where id <> ? returning *", [id(4)]);
    const first = await hold("channel_deliveries", [id(4)]), off = store.run((channels) => channels.withdraw(slack.id, at(1)));
    await waiting(1);
    for (const row of added) await store.sql("insert into channel_deliveries select * from jsonb_populate_record(null::channel_deliveries, ?::jsonb)", [JSON.stringify(row)]);
    const second = await hold("channel_deliveries", [id(1)]);
    await first(); await waiting(1);
    const refreshed = store.run((channels) => channels.refreshRequest(world.org, request, at(1)));
    await waiting(2); await second();
    expect([await off, await refreshed]).toEqual([3, 2]);
  });

  /** An organization beside the one of the test, with one person who is linked on Slack. */
  const elsewhere = async (state: ChannelRecord["state"]) => {
    const [org, member] = [randomUUID(), randomUUID()], theirs = channelStore(world.orm, org);
    await store.sql("insert into organizations (id, slug, name, created_at, updated_at) values (?, ?, 'Other', now(), now())", [org, org]); await store.sql("insert into users (id, display_name, enabled, created_at) values (?, 'Dana', true, now())", [member]);
    await store.sql("insert into memberships (id, organization_id, user_id, role, enabled) values (?, ?, ?, 'operator', true)", [member, org, member]);
    const channel = await theirs.channel("slack", { state });
    return { ...theirs, org, slack: channel, account: await theirs.linked(channel.id, member, "UD") };
  };
  const ended = (work: Promise<unknown>) => work.then(() => "done", (error: { code?: string }) => error.code);
  it.runIf(postgres).each(["refreshRequest", "endLinks", "withdraw"] as const)("takes no message of a channel that is turned on while it chooses, and so is not stopped by %s", async (then) => {
    const other = await elsewhere("checking"), request = randomUUID();
    await other.run((channels) => channels.plan([other.card({ channelId: other.slack.id, accountId: other.account }, request, { availableAt: at(0) })], at(0)));
    await store.sql("update channel_deliveries set messages_json = '[{\"conversation\":\"D\",\"message\":\"1\"}]'");
    // Somebody has the only channel that is on, a worker chooses, and meanwhile the check of the other channel succeeds.
    const release = await hold("channels", [slack.id]), chosen = claim(1), claimed = ended(chosen);
    await orWaits(claimed);
    await other.run((channels) => channels.setState(other.slack, ["checking"], "on", {}));
    let locked!: () => void, go!: () => void; const has = new Promise<void>((resolve) => { locked = resolve; }), gate = new Promise<void>((resolve) => { go = resolve; });
    const changed = ended(other.run(async (channels) => { await channels.lockAccount(other.org, other.account); locked(); await gate;
      await { refreshRequest: () => channels.refreshRequest(other.org, request, at(1)), endLinks: () => channels.endLinks([other.account], at(1)), withdraw: () => channels.withdraw(other.slack.id, at(1)) }[then](); }));
    await has; await release(); await orWaits(claimed); go();
    expect([await claimed, await changed, await chosen]).toEqual(["done", "done", []]);
  });
  it.runIf(postgres)("waits for no other organization, and leaves what is busy for the next round", async () => {
    const other = await elsewhere("on"), request = randomUUID();
    await plan(alice, request); await other.run((channels) => channels.plan([other.card({ channelId: other.slack.id, accountId: other.account }, request, { availableAt: at(1) })], at(0)));
    await store.sql("update channels set check_at = ?, config_json = '{\"receive\":\"connection\"}'", [at(0)]);
    const release = await hold("channels", [slack.id]);
    expect(await orWaits(claim(2))).toMatchObject([{ accountId: other.account }]);
    const calls: Partial<Record<keyof ChannelRepository, (channels: ChannelRepository) => Promise<unknown>>> = { claim: (channels) => channels.claim("slack", "worker", at(2), at(62), PACE), claimCheck: async (channels) => (await channels.claimCheck(["slack"], at(2), at(62)))?.id,
      claimListener: async (channels) => (await channels.claimListener("slack", "a", at(2), at(32)))?.id, lookAgain: (channels) => channels.lookAgain(at(1), 200, at(2)), deleteOld: (channels) => channels.deleteOld(at(-9), 200) };
    const seen: Record<string, unknown> = {};
    for (const [name, call] of Object.entries(calls)) seen[name] = await orWaits(store.run(call));
    expect(seen).toEqual({ claim: [], claimCheck: other.slack.id, claimListener: other.slack.id, lookAgain: [], deleteOld: 0 });
    await release();
    expect((await claim(2)).map(({ accountId }) => accountId)).toEqual([alice]);
  });
  it.runIf(postgres)("gives a channel its turn that somebody holds most of the time", async () => {
    await plan(alice, randomUUID());
    let over = false, rounds = 0;
    const busy = (async () => { while (!over) { const release = await hold("channels", [slack.id]); await pause(40); await release(); await pause(5); } })();
    for (let taken = 0; !taken && rounds < 500; rounds++) { taken = (await claim(1)).length; await pause(10); }
    over = true; await busy;
    expect(rounds).toBeLessThan(500);
  });

  it("keeps its distance between messages, and between two to one person", async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    await plan(alice, first); await plan(bob, first);
    const [one] = await claim(0);
    expect([one?.status, one?.attempts, (await claim(0)).length]).toEqual(["sending", 1, 0]);
    const [two] = await claim(0.3);
    await settle(one!, { status: "sent", shown: "digest", message: { conversation: "D", message: "1" } }, 0.4); await settle(two!, { status: "sent", shown: "digest", message: { conversation: "D", message: "2" } }, 0.4);
    await plan(one!.accountId, second);
    expect([(await claim(1.2)).length, (await claim(1.5)).length]).toEqual([0, 1]);
  });

  it("keeps its distance between updates, and lets the card of the person who pressed go one step early", async () => {
    const request = randomUUID();
    const mine = await posted(alice, request, 0); await posted(bob, request, 2);
    await store.run((channels) => channels.refreshRequest(world.org, request, at(10)));
    const [first] = await claim(10);
    expect([Boolean(first), (await claim(10.1)).length]).toEqual([true, 0]);
    await settle(first!, { status: "sent", shown: "new" }, 10.1);
    const other = first!.id === mine.id ? (await row(bob, request)).id : mine.id;
    await store.run((channels) => channels.answered(other, "late", { conversation: "D", message: "copy" }, at(10.2)));
    const [early] = await claim(10.2);
    expect(early).toMatchObject({ id: other, priority: 0, reply: "late", messages: [expect.anything(), { conversation: "D", message: "copy" }] });
    await settle(early!, { status: "sent", shown: "new" }, 10.3);
    await store.sql("update channels set update_after = ?", [at(50)]);
    await store.run((channels) => channels.answered(other, null, null, at(20)));
    expect((await claim(20)).length, "not when the platform asked for 30 seconds").toBe(0);
  });

  it.each([["when nothing was updated before", false], ["right after another update", true]])("updates the cards of three people who press at the same moment one after the other, the first at once, %s", async (_when, updated) => {
    const ids: string[] = [], people = [alice, bob, await store.linked(slack.id, world.carol.membershipId, "UC"), await store.linked(slack.id, world.admin.membershipId, "UX")], earlier = randomUUID();
    for (const [index, person] of people.entries()) ids.push((await posted(person, index ? randomUUID() : earlier, index * 2)).id);
    if (updated) { await store.run((channels) => channels.refreshRequest(world.org, earlier, at(20))); expect((await claim(20)).length).toBe(1); }
    for (const id of ids.slice(1)) await store.run((channels) => channels.answered(id, null, null, at(20)));
    const taken: number[] = [];
    for (const seconds of [20, 20.1, 21.2, 21.3, 21.4, 22.5, 22.6, 22.7, 30]) if ((await claim(seconds)).length) taken.push(seconds);
    expect(taken).toEqual([20, 21.3, 22.6]);
  });

  it("shows a card again when it changed while it was being sent, and keeps the copy of a lost lease", async () => {
    const request = randomUUID();
    await plan(alice, request);
    const [taken] = await claim(0);
    await store.run((channels) => channels.refreshRequest(world.org, request, at(1)));
    expect(await settle(taken!, { status: "sent", shown: "old", message: { conversation: "D", message: "1" } }, 2)).toEqual({ held: true, noted: false });
    expect(await row(alice, request)).toMatchObject({ status: "pending", shown: "old" });
    const [again] = await claim(3);
    expect(await settle(again!, { status: "sent", message: { conversation: "D", message: "2" } }, 4, { channel: { version: 1, problem: "x" } }, "somebody else")).toEqual({ held: false, noted: false });
    expect(await row(alice, request)).toMatchObject({ status: "sending", wanted: 3, messages_json: [{ conversation: "D", message: "1" }, { conversation: "D", message: "2" }] });
    expect((await store.run((channels) => channels.findById(slack.id)))?.problem).toBeNull();
    expect((await claim(64, "next")).map(({ id }) => id), "a worker that went away").toEqual([taken!.id]);
  });

  it("writes what an attempt taught about the channel only for the settings it used, but always waits when told to", async () => {
    await plan(alice, randomUUID());
    const [taken] = await claim(0);
    const broken = { state: { from: ["on", "waiting"] as const, to: "broken" as const }, problem: "token", checkAt: at(300), postAfter: at(30) };
    expect(await settle(taken!, { status: "pending", availableAt: at(1), countAttempt: false, errorCode: "unclear" }, 0, { channel: { version: 7, ...broken }, account: { problem: "gone", address: null } })).toEqual({ held: true, noted: false });
    expect(await store.run((channels) => channels.findById(slack.id))).toMatchObject({ state: "on", problem: null });
    expect(new Date((await store.sql<{ post_after: string }>("select post_after from channels"))[0]!.post_after)).toEqual(at(30));
    expect(await store.run((channels) => channels.findAccount(world.org, alice))).toMatchObject({ problem: "gone", address: null, externalId: "UA" });
    const [again] = await claim(31);
    expect(again).toMatchObject({ attempts: 1, errorCode: "unclear" });
    expect(await settle(again!, { status: "pending" }, 32, { channel: { version: 1, ...broken } })).toEqual({ held: true, noted: true });
    expect(await store.run((channels) => channels.findById(slack.id))).toMatchObject({ state: "broken", problem: "token" });
  });

  it("sends nothing while the channel does not work, and only updates while it closes", async () => {
    await posted(alice, randomUUID(), 0); await plan(bob, randomUUID());
    await store.sql("update channel_deliveries set status = 'pending', available_at = ?", [at(1)]);
    for (const state of ["waiting", "broken", "off", "checking"]) { await store.sql("update channels set state = ?", [state]); expect((await claim(10)).length, state).toBe(0); }
    await store.sql("update channels set state = 'closing'");
    expect([(await claim(10)).map(({ accountId }) => accountId), await claim(20)]).toEqual([[alice], []]);
  });

  it("takes the notices of one person together, also the ones that are due within a minute", async () => {
    const email = await store.channel("email"), account = await store.linked(email.id, world.alice.membershipId, "a@example.com");
    const notice = async (seconds: number) => { const id = randomUUID();
      await store.sql("insert into notifications (id, organization_id, kind, title, body, link, created_at) values (?, ?, 'test', 'T', 'B', '/', now())", [id, world.org]);
      await store.run((channels) => channels.plan([{ ...store.card({ channelId: email.id, accountId: account }, id), kind: "notice", notificationId: id, requestId: null, revision: null, availableAt: at(seconds) }], at(0))); };
    for (const seconds of [60, 90, 119, 200]) await notice(seconds);
    const taken = await store.run((channels) => channels.claim("email", "worker", at(60), at(240), { pace: { postMs: 2400, updateMs: 2400 }, notices: 20 }));
    expect(taken.map(({ availableAt }) => (availableAt.getTime() - start) / 1000)).toEqual([60, 90, 119]);
    await store.run((channels) => channels.settle("worker", taken[0]!, { row: { status: "sent" } }, at(61)));
    expect((await store.sql("select 1 from channel_deliveries where status = 'sent' and messages_json = '[]'")).length).toBe(1);
  });

  it("takes the rest of a mail together when its worker went away", async () => {
    const email = await store.channel("email"), account = await store.linked(email.id, world.alice.membershipId, "a@example.com"), MAIL = { pace: { postMs: 2400, updateMs: 2400 }, notices: 20 };
    for (let count = 0; count < 5; count++) { const id = randomUUID();
      await store.sql("insert into notifications (id, organization_id, kind, title, body, link, created_at) values (?, ?, 'test', 'T', 'B', '/', now())", [id, world.org]);
      await store.run((channels) => channels.plan([{ ...store.card({ channelId: email.id, accountId: account }, id), kind: "notice", notificationId: id, requestId: null, revision: null, availableAt: at(0) }], at(0))); }
    const take = (owner: string, seconds: number) => store.run((channels) => channels.claim("email", owner, at(seconds), at(seconds + 180), MAIL));
    expect([(await take("dies", 0)).length, (await take("next", 179)).length]).toEqual([5, 0]);
    expect((await take("next", 180)).map(({ attempts }) => attempts)).toEqual([2, 2, 2, 2, 2]);
  });

  it("sends a fresh change before the closed cards of somebody whose link ended", async () => {
    const open = (await world.start(world.alice, `behind-${randomUUID()}`))!;
    start = Date.now();
    const copies = (accountId: string, status: string, priority: number, count: number) => store.sql(`insert into channel_deliveries (id, organization_id, channel_id, account_id, kind, request_id, revision, click_key, status, priority, messages_json, available_at, give_up_at, sent_at, created_at, updated_at)
      select gen_random_uuid(), ?, ?, ?, 'card', gen_random_uuid(), 1, gen_random_uuid(), ?, ?, '[{"conversation":"D","message":"1"}]', ?, ?, ?, ?, ? from generate_series(1, ?)`, [world.org, slack.id, accountId, status, priority, at(-99), at(99), at(-99), at(-99), at(-99), count]);
    const fresh = await posted(bob, randomUUID(), -50), stillOpen = await posted(alice, open.id, -40);
    await copies(alice, "sent", 2, 200); await copies(alice, "pending", 2, 1);
    expect(await store.run((channels) => channels.endLinks([alice], at(0)))).toBe(1);
    await store.run((channels) => channels.refreshRequest(world.org, fresh.requestId!, at(1)));
    expect(await store.sql("select priority, count(*)::int as cards from channel_deliveries where status = 'pending' group by priority order by priority")).toEqual([{ priority: 2, cards: 3 }, { priority: 3, cards: 200 }]);
    const first: string[] = [];
    for (let seconds = 2; seconds < 10; seconds += 2) { const [taken] = await claim(seconds); first.push(taken!.accountId === bob ? "fresh" : taken!.id === stillOpen.id ? "open" : taken!.priority === 2 ? "changed before" : "closed"); await settle(taken!, { status: "sent", shown: "new" }, seconds); }
    expect(first.slice(0, 3).sort()).toEqual(["changed before", "fresh", "open"]); expect(first[3]).toBe("closed");
    // Another reason brings such a card forward, and a press most of all.
    const old = await store.sql<{ id: string; request_id: string }>("select id, request_id from channel_deliveries where priority = 3 limit 2");
    await store.run((channels) => channels.refreshRequest(world.org, old[0]!.request_id, at(20))); await store.run((channels) => channels.answered(old[1]!.id, "late", null, at(20)));
    expect((await claim(20))[0]).toMatchObject({ id: old[1]!.id, priority: 0 });
    expect((await store.sql("select priority from channel_deliveries where id = ?", [old[0]!.id]))).toEqual([{ priority: 2 }]);
  });

  it("refreshes a card that failed but is out, and leaves the time of one that was not sent", async () => {
    const request = randomUUID();
    await posted(alice, request, 0); await plan(bob, request, { availableAt: at(900) });
    await store.sql("update channel_deliveries set status = 'failed' where account_id = ?", [alice]);
    expect(await store.run((channels) => channels.refreshRequest(world.org, request, at(5)))).toBe(2);
    expect([(await row(alice, request)).status, (await row(bob, request)).wanted]).toEqual(["pending", 2]);
    expect((await claim(10)).map(({ accountId }) => accountId)).toEqual([alice]);
  });

  it("looks at open cards every five minutes, and at a closed one once more", async () => {
    const request = await world.start(world.alice, `look-${randomUUID()}`);
    start = Date.now();
    await posted(alice, request!.id, 0); await posted(bob, request!.id, 2);
    const look = (seconds: number) => store.run(async (channels) => (await channels.lookAgain(at(seconds - 300), 200, at(seconds))).length);
    expect([await look(100), await look(303), await look(304)]).toEqual([0, 2, 0]);
    await world.decide(world.bob, request!, "reject");
    await store.sql("update decision_requests set updated_at = ? where id = ?", [at(310), request!.id]);
    expect([await look(311), await look(312)]).toEqual([2, 0]);
  });

  it("looks again at a card that was being sent while its approval was decided, and not for ever", async () => {
    const request = await world.start(world.alice, `late-${randomUUID()}`);
    start = Date.now();
    await plan(bob, request!.id);
    const [open] = await claim(0);
    // The card was made with buttons. Nobody hears of the decision, because its event is lost.
    await world.decide(world.carol, request!, "reject"); await store.sql("update decision_requests set updated_at = ? where id = ?", [at(5), request!.id]);
    await settle(open!, { status: "sent", shown: "with buttons", message: { conversation: "D", message: "1" } }, 20);
    const look = (seconds: number) => store.run(async (channels) => (await channels.lookAgain(at(seconds - 300), 200, at(seconds))).length), seen: number[] = [];
    for (const seconds of [30, 79, 81, 82, 142, 203, 300, 3600, DAY / 1000]) if (await look(seconds)) seen.push(seconds);
    expect(seen).toEqual([81, 142]);
  });

  it("knows when the twentieth card of an agent went to somebody", async () => {
    const requests = await Promise.all(Array.from({ length: 20 }, async () => randomUUID()));
    const template = await world.start(world.alice, `busy-${randomUUID()}`);
    for (const id of requests) await store.sql(`insert into decision_requests select (jsonb_populate_record(r, jsonb_build_object('id', ?::text, 'request_key', ?::text))).* from decision_requests r where id = ?`, [id, id, template!.id]);
    const busy = () => store.run((channels) => channels.busyWith(world.agentId, [alice, bob]));
    for (const [index, id] of requests.entries()) { expect((await busy()).size).toBe(0); await plan(alice, id, { availableAt: at(1000 + index) }); }
    expect([...await busy()]).toEqual([[alice, at(1000)]]);
  });

  it("links another account without reaching the old cards, and never an account of somebody else", async () => {
    const request = randomUUID();
    await posted(alice, request, 0);
    const link = async (membershipId: string, externalId: string) => { const pending = store.newAccount(slack.id, membershipId); await store.run((channels) => channels.saveAccount(pending));
      return { id: pending.id, result: await store.run((channels) => channels.link(pending.id, { externalId, address: null, label: "New\u0000 name" }, at(5))) }; };
    expect((await link(world.carol.membershipId, "UB")).result).toBe("taken");
    const moved = await link(world.alice.membershipId, "UNEW");
    expect(moved.result).toBe("linked");
    expect(await store.run((channels) => channels.accountsOf(world.org, [world.alice.membershipId]))).toMatchObject([{ id: moved.id, state: "linked", externalId: "UNEW", label: "New\uFFFD name", pending: null }]);
    expect(await store.run((channels) => channels.findAccount(world.org, alice))).toMatchObject({ state: "ended", externalId: null, address: null });
    expect((await row(alice, request)).status, "the old card is emptied").toBe("pending");
    expect(await store.run((channels) => channels.link(moved.id, { externalId: "UZ", address: null, label: "" }, at(6)))).toBe("gone");
  });

  it("gives one outside account to one of two people who prove it at the same time", async () => {
    const pending = [world.alice, world.carol].map((person) => store.newAccount(slack.id, person.membershipId));
    for (const account of pending) await store.run((channels) => channels.saveAccount(account));
    const results = await Promise.all(pending.map((account) => store.run((channels) => channels.link(account.id, { externalId: "USAME", address: null, label: "" }, at(1)))));
    expect(results.sort()).toEqual(["linked", "taken"]);
  });

  it("ends links once, remembers the choice, and finds only the links that can be reached", async () => {
    await store.run(async (channels) => { await channels.saveAccount({ ...(await channels.lockAccount(world.org, alice))!, notify: "all" }); await channels.setQuietHours(world.org, world.alice.membershipId, { from: "22:00", to: "07:00", timeZone: "UTC" }); });
    const members = [world.alice.membershipId, world.bob.membershipId, world.carol.membershipId];
    const reached = () => store.run(async (channels) => (await channels.destinations(world.org, members)).map(({ accountId, notify, quietHours }) => [accountId, notify, quietHours?.from ?? null]).sort());
    expect(await reached()).toEqual([[alice, "all", "22:00"], [bob, "needs_me", null]].sort());
    expect([await store.run((channels) => channels.endLinks([alice], at(1))), await store.run((channels) => channels.endLinks([alice], at(2)))]).toEqual([1, 0]);
    expect([await store.run((channels) => channels.lastChoice(slack.id, world.alice.membershipId)), await store.run((channels) => channels.lastChoice(slack.id, world.carol.membershipId))]).toEqual(["all", undefined]);
    expect((await reached()).length).toBe(1);
    await store.sql("update channels set state = 'closing'");
    expect(await reached()).toEqual([]);
  });

  it("wakes the cards that may have buttons when a channel is turned off, and forgets everything only then", async () => {
    const request = await world.start(world.alice, `off-${randomUUID()}`);
    start = Date.now();
    await posted(alice, request!.id, 0); await posted(alice, randomUUID(), 5); await plan(bob, request!.id);
    expect((await store.run((channels) => channels.counts(world.org))).get(slack.id)).toEqual({ linked: 2, waiting: 1, notSent: 0, openCards: 1 });
    expect(await store.run((channels) => channels.forget(slack.id, at(9)))).toBeUndefined();
    expect(await store.run((channels) => channels.withdraw(slack.id, at(10)))).toBe(1);
    expect([(await row(alice, request!.id)).status, (await row(bob, request!.id)).status]).toEqual(["pending", "skipped"]);
    await store.sql("update channels set state = 'off'");
    expect(await store.run((channels) => channels.forget(slack.id, at(20)))).toBe(2);
    expect(await store.run((channels) => channels.findById(slack.id))).toMatchObject({ config: {}, secret: null, heardAt: null, version: 2, state: "off" });
    expect(await store.sql("select 1 from channel_deliveries where messages_json <> '[]' or status in ('pending', 'sending')")).toEqual([]);
    expect((await store.run((channels) => channels.told(world.org, request!.id))).map(({ name, status }) => [name, status])).toEqual([["alice", "sent"], ["bob", "skipped"]]);
  });

  it("keeps on record what was sent when a channel is forgotten, and nothing that could reach it again", async () => {
    const [changed, never, lost] = [randomUUID(), randomUUID(), randomUUID()];
    await posted(alice, changed, 0); await plan(bob, never); await plan(alice, lost, { availableAt: at(5) });
    await store.sql("update channel_deliveries set status = 'failed', error_code = 'moved' where request_id in (?, ?)", [changed, never]);
    const [sending] = await claim(5), late = { conversation: "D-OLD", message: "9" };
    await store.sql("update channels set state = 'off'"); await store.run((channels) => channels.forget(slack.id, at(6)));
    const now = async () => [(await row(alice, changed)).status, (await row(bob, never)).status, (await row(alice, lost)).status];
    expect(await now()).toEqual(["sent", "failed", "skipped"]);
    expect((await store.run((channels) => channels.notSent(slack.id, 10))).map(({ name }) => name), "what was sent is not in this list").toEqual(["bob"]);
    // Its answer comes late, also when the channel works for another workspace by now. So does a press that was saved before.
    for (const state of ["off", "on"]) {
      await store.sql("update channels set state = ?", [state]);
      expect(await settle(sending!, { status: "sent", shown: "x", message: late }, 7)).toEqual({ held: false, noted: false });
      await store.run((channels) => channels.answered(sending!.id, "channel_off", late, at(7)));
      expect([await now(), await store.sql("select 1 from channel_deliveries where messages_json <> '[]'"), await claim(20)], state).toEqual([["sent", "failed", "skipped"], [], []]);
    }
  });
  it("keeps the late message of a link that ended while the channel was off, because it can still be emptied", async () => {
    const request = randomUUID(), late = { conversation: "D", message: "9" };
    await plan(alice, request);
    const [sending] = await claim(0);
    await store.run((channels) => channels.endLinks([alice], at(1)));
    await store.sql("update channels set state = 'off'"); await store.sql("update channel_deliveries set status = 'skipped', lease_owner = null");
    await settle(sending!, { status: "sent", shown: "x", message: late }, 2);
    expect(await row(alice, request)).toMatchObject({ status: "pending", messages_json: [late] });
  });

  it("finds a card by its key in its own channel only, lists what was given up, and removes old rows", async () => {
    const request = await world.start(world.alice, `key-${randomUUID()}`);
    start = Date.now();
    const taken = await posted(alice, request!.id, 0);
    const other = await store.channel("teams");
    const find = (channelId: string, key: string) => store.run(async (channels) => (await channels.byClickKey(channelId, key))?.id);
    expect([await find(slack.id, taken.clickKey), await find(other.id, taken.clickKey), await find(slack.id, "not a key")]).toEqual([taken.id, undefined, undefined]);
    await plan(bob, request!.id);
    await settle((await claim(5))[0]!, { status: "failed", errorCode: "too_long" }, 6);
    expect(await store.run((channels) => channels.notSent(slack.id, 10))).toEqual([{ id: expect.any(String), name: "bob", what: request!.title, errorCode: "too_long", at: at(6) }]);
    expect([await store.run((channels) => channels.deleteOld(at(-90 * DAY / 1000), 10)), await store.run((channels) => channels.deleteOld(at(100), 10))]).toEqual([0, 2]);
  });
});
