import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { onEachDatabase } from "../../adapters/db/approvals.test.support";
import { SecurityAuditEntity } from "../../adapters/db/entities";
import { fakeChannel } from "../../adapters/testing/fake-channel";
import type { SignedRequest } from "../../application/ports/channels";
import { RateLimitError } from "../../application/ports/rate-limit";
import { channelSecretPlace } from "../../application/ports/secret-box";
import type { ChannelRecord, ChannelState, Json } from "../../domain/channel-model";
import { ChannelList } from "./list";
import { adaptersOf, pressSuite } from "./presses.test.support";

const OK = { status: 200, body: null };

onEachDatabase("a request to the address of a channel", (open) => {
  const s = pressSuite(open);
  const ready = async () => { await s.link(s.w.bob); await s.link(s.w.carol); const request = await s.asked(); await s.send(request.id, [s.w.bob, s.w.carol]); return request; };
  const from = (person: string, options?: Parameters<typeof s.fake.platform.press>[2], button: "approve" | "reject" | "probe" | "unknown" = "approve") => s.fake.platform.press(s.card(person).ref, button, options);
  /** What an administrator does in the browser. */
  const save = (change: (channel: ChannelRecord) => Partial<ChannelRecord>) => s.work(async ({ channels }) => { const stored = (await channels.lockChannel(s.w.org, "slack"))!; return (await channels.save({ ...stored, ...change(stored) }))!; });
  const sealed = (secret: Json) => s.box.seal(channelSecretPlace(s.slack), secret);
  const budgets = () => s.store.sql<{ id: string; count: number }>("select id, count from security_rate_buckets where id like 'press:%' order by id");
  const heardAt = async () => (await s.work(({ channels }) => channels.findById(s.slack.id)))!.heardAt;
  /** A list whose reads are counted, at a time of the test's own. */
  const counted = () => { const time = { now: 0 }, read = vi.fn(() => s.work(({ channels }) => channels.all())); return { time, read, list: new ChannelList(read, () => time.now) }; };

  it("is refused when anything about it is forged, and then nothing is written and nobody learns why", async () => {
    await ready();
    await s.store.sql("update channels set heard_at = null");
    for (const [forge, status] of [["signature", 401], ["empty", 401], ["old", 401], ["app", 403], ["tenant", 403], ["group", 403]] as const)
      expect(await s.inbox().receive(s.slack.id, from("U-BOB", { forge })), forge).toEqual({ status, body: null });
    const real = from("U-BOB"), text = new TextDecoder().decode(real.body), altered = (body: string): SignedRequest => ({ header: real.header, body: new TextEncoder().encode(body) });
    for (const body of ["", "{}", text.replace("U-BOB", "U-EVE"), text.replace("\"approve\"", "\"reject\""), `${text} `]) expect(await s.inbox().receive(s.slack.id, altered(body)), body.slice(0, 9)).toEqual({ status: 401, body: null });
    expect(await s.inbox().receive(s.slack.id, { header: () => null, body: real.body })).toEqual({ status: 401, body: null });
    expect([await s.saved(), await budgets(), await heardAt(), s.refused.length]).toEqual([[], [], null, 12]);
  });

  it("finds no channel under an unknown ID, or one that has no buttons, and asks nothing where no chat is allowed", async () => {
    await ready();
    const { list, read } = counted(), mail = await s.store.channel("email", { config: fakeChannel("email").channel.config }), hook = await s.store.channel("webhook", { config: { url: "https://hooks.example.com/x" } });
    const inbox = s.inbox({ channels: list });
    for (const id of [randomUUID(), "", "x", "../x", "' or 1=1", mail.id, hook.id]) expect(await inbox.receive(id, from("U-BOB")), id).toEqual({ status: 404, body: null });
    expect([read.mock.calls.length, s.refused]).toEqual([1, []]);
    const without = counted();
    expect(await s.inbox({ channels: without.list, adapters: { ...adaptersOf(s.fake), slack: undefined } }).receive(s.slack.id, from("U-BOB"))).toEqual({ status: 404, body: null });
    expect(without.read).not.toHaveBeenCalled();
  });

  it("is refused while the channel takes no presses at its address", async () => {
    await ready();
    const proof = vi.spyOn(s.fake.adapter.chat!, "receive"), at = async (change: string, args: unknown[] = []) => { await s.store.sql(`update channels set ${change}`, args); return s.inbox({ channels: counted().list }).receive(s.slack.id, from("U-BOB")); };
    for (const state of ["off", "checking", "broken", "closing"] satisfies ChannelState[]) expect(await at("state = ?", [state]), state).toEqual({ status: 403, body: null });
    expect(await at("state = 'on', config_json = config_json || '{\"receive\":\"connection\"}'::jsonb"), "a worker holds a connection for it").toEqual({ status: 403, body: null });
    expect(await at("config_json = config_json || '{\"receive\":\"pigeon\"}'::jsonb"), "settings that this release does not allow").toEqual({ status: 403, body: null });
    expect(await at("config_json = config_json || '{\"receive\":\"address\"}'::jsonb, secret_ciphertext = 'x'"), "a secret that does not open").toEqual({ status: 403, body: null });
    expect(proof, "nobody has to look at what it says").not.toHaveBeenCalled();
    await s.store.sql("update channels set secret_ciphertext = ?", [s.slack.secret!.ciphertext]);
    expect(await at("state = 'waiting'"), "the platform does not answer us, and asks us").toEqual(OK);
    // The list of this process still says that it works.
    const { list } = counted(); await list.byId(s.slack.id);
    await s.store.sql("update channels set state = 'broken'");
    expect(await s.inbox({ channels: list }).receive(s.slack.id, from("U-BOB"))).toEqual({ status: 403, body: null });
    await s.store.sql("update channels set state = 'on'"); await save(() => ({ state: "closing" }));
    expect(await s.inbox({ channels: list }).receive(s.slack.id, from("U-BOB"))).toEqual({ status: 403, body: null });
    expect((await s.saved()).length).toBe(1);
  });

  it("counts with a secret that was typed a moment ago, and never with the one it replaced", async () => {
    await ready();
    const { list, time, read } = counted(), inbox = s.inbox({ channels: list }), card = s.card("U-BOB"), before = { ...s.fake.channel.secret }, typed = { ...before, signing: "another-signing-secret" };
    const press = (secret: Json) => { Object.assign(s.fake.channel.secret, secret); try { return s.fake.platform.press(card.ref, "approve"); } finally { Object.assign(s.fake.channel.secret, before); } };
    expect(await inbox.receive(s.slack.id, press(before))).toEqual(OK);
    await s.store.sql("delete from security_rate_buckets"); await s.store.sql("update channels set heard_at = null");
    const secret = await sealed(typed); await save(() => ({ secret }));
    // Somebody has the old one. This process still believes in it, and the database does not.
    expect(await inbox.receive(s.slack.id, press(before))).toEqual({ status: 401, body: null });
    expect([(await s.saved()).length, await budgets(), await heardAt(), read.mock.calls.length], "it uses up nobody's presses").toEqual([1, [], null, 1]);
    // Two at once with the new one: the list is read again for the first, and both are fine.
    expect(await Promise.all([inbox.receive(s.slack.id, press(typed)), inbox.receive(s.slack.id, press(typed))])).toEqual([OK, OK]);
    expect([(await s.saved()).length, read.mock.calls.length]).toEqual([3, 2]);
    expect(await heardAt()).toBeInstanceOf(Date);

    // The other way around: proven with the settings of before, and the same secret is good with those of now.
    await save(({ config }) => ({ config: { ...config, publicOrigin: "https://hooks.example.com" } }));
    expect(await inbox.receive(s.slack.id, press(typed)), "proven again, without a word to the person").toEqual(OK);
    expect((await s.saved()).length).toBe(4);
    // Replaced once more right after the list was read again: refused until the list is ten seconds old, and never confirmed.
    await save(() => ({ secret: s.slack.secret }));
    expect(await inbox.receive(s.slack.id, press(before))).toEqual({ status: 401, body: null });
    time.now += 10_000;
    expect(await inbox.receive(s.slack.id, press(before))).toEqual(OK);
  });

  it("is not confirmed when the settings change faster than it can be proven", async () => {
    await ready();
    const real = s.fake.adapter.chat!, chat = { ...real, receive: async (...args: Parameters<typeof real.receive>) => { const inbound = await real.receive(...args); await save(() => ({})); return inbound; } };
    expect(await s.inbox({ adapters: { ...adaptersOf(s.fake), slack: { ...s.fake.adapter, chat } } }).receive(s.slack.id, from("U-BOB"))).toEqual({ status: 401, body: null });
    expect([(await s.saved()).length, s.refused]).toEqual([0, ["slack"]]);
  });

  it("is not confirmed when it could not be saved", async () => {
    await ready();
    let runs = 0;
    for (const broken of [1, 2]) {
      runs = 0;
      const work: Parameters<typeof s.inbox>[0] = { work: { run: (run) => ++runs === broken ? Promise.reject(new Error("no database")) : s.work(run) } };
      await expect(s.inbox(work).receive(s.slack.id, from("U-BOB")), String(broken)).rejects.toThrow("no database");
    }
    await expect(s.inbox({ work: { run: (run) => s.work(async (ports) => run({ ...ports, outbox: Object.assign(Object.create(ports.outbox) as typeof ports.outbox, { enqueueOnce: async () => { throw new Error("full"); } }) })) } }).receive(s.slack.id, from("U-BOB"))).rejects.toThrow("full");
    await expect(s.inbox({ channels: new ChannelList(async () => { throw new Error("no database"); }) }).receive(s.slack.id, from("U-BOB"))).rejects.toThrow("no database");
    expect([(await s.saved()).length, s.refused]).toEqual([0, []]);
  });

  it("proves the way in, also when there is nothing to do", async () => {
    await ready(); await s.store.sql("update channels set heard_at = null");
    for (const button of ["probe", "unknown"] as const) { expect(await s.inbox().receive(s.slack.id, from("U-BOB", {}, button)), button).toEqual(OK); expect(await heardAt()).toBeInstanceOf(Date); await s.store.sql("update channels set heard_at = null"); }
    expect([await s.saved(), await budgets()]).toEqual([[], []]);
    await s.press(s.card("U-BOB"));
    expect(await heardAt()).toBeInstanceOf(Date);
  });

  it("is limited for each account, after the proof", async () => {
    const request = await ready(), inbox = s.inbox();
    for (let forged = 0; forged < 40; forged++) await inbox.receive(s.slack.id, from("U-BOB", { forge: "signature" }));
    const last = from("U-BOB");
    for (let times = 0; times < 40; times++) expect(await inbox.receive(s.slack.id, last), "a repeat uses nothing up").toEqual(OK);
    for (let press = 1; press < 30; press++) expect(await inbox.receive(s.slack.id, from("U-BOB")), String(press)).toEqual(OK);
    for (let times = 0; times < 5; times++) expect(await inbox.receive(s.slack.id, last), "it was saved, so the platform hears that, however often it asks").toEqual(OK);
    const error = await inbox.receive(s.slack.id, from("U-BOB")).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RateLimitError);
    expect((await s.saved()).length, "what is refused is not saved").toBe(30);
    expect(await inbox.receive(s.slack.id, from("U-CAROL")), "another person").toEqual(OK);
    expect(await s.act()).toBe(31);
    expect(await s.became(request.id)).toEqual({ status: "approved", decisions: ["approve"], commands: 1, refusals: Array(30).fill("already_decided"), recorded: ["slack:approve"], waiting: 0 });
  });

  it("can come a thousand times in ten seconds, forged, without a write, and keeps nobody from deciding", async () => {
    const request = await ready(), { list, time, read } = counted(), run = vi.fn(s.work), inbox = s.inbox({ channels: list, work: { run: run as typeof s.work } });
    const facts = () => s.w.orm.em.fork().count(SecurityAuditEntity, {}), before = await facts(), forged = [from("U-BOB", { forge: "signature" }), from("U-CAROL", { forge: "empty" }), from("U-BOB", { forge: "app" })];
    for (let batch = 0; batch < 10; batch++) {
      time.now = batch * 999;
      const answers = await Promise.all(Array.from({ length: 100 }, (_, index) => inbox.receive(s.slack.id, forged[index % 3]!)));
      expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([401, 403]));
    }
    expect([read.mock.calls.length, run.mock.calls.length, await facts(), await budgets(), (await s.saved()).length, s.refused.length]).toEqual([2, 0, before, [], 0, 1000]);
    expect(await inbox.receive(s.slack.id, from("U-BOB"))).toEqual(OK);
    expect(await s.act()).toBe(1);
    expect(await s.became(request.id)).toMatchObject({ status: "approved", commands: 1, recorded: ["slack:approve"] });
  });
});
