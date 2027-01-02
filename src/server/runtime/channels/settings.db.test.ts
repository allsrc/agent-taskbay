import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { onEachDatabase, pause, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { MembershipEntity, NotificationEntity, NotificationRecipientEntity, OutboxMessageEntity, SecurityAuditEntity, TeamEntity, TeamMembershipEntity } from "../../adapters/db/entities";
import { createGrant } from "../../adapters/db/grant-repository";
import { provisionIdentity } from "../../adapters/db/identity-repository";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { personActor, type PersonActor } from "../../application/ports/actor";
import { WEBHOOK_TOPIC } from "../../application/ports/notifications";
import { channelSecretPlace } from "../../application/ports/secret-box";
import type { ChannelKind, ChannelsAllowed, Json } from "../../domain/channel-model";
import { createNotificationDelivery, createNotificationFanout, resetNotificationChannelForTests } from "../notification-delivery";
import { channelStatus, sendTestNotification } from "../notifications";
import { createChannelSettings, readChannels, readNotSent } from "./settings";

const ALLOWED: ChannelsAllowed = { webhook: true, slack: true, teams: false, emailHosts: ["smtp.example.com", "smtp.example.net"], testOrigin: null };
const KEY = "the-key-of-the-webhook-".padEnd(40, "k"), TOKEN = "xoxb-the-bot-token", SIGNING = "the-signing-secret-of-slack", PASSWORD = "the password of the mail server";
const SECRETS = [KEY, TOKEN, SIGNING, PASSWORD];
const SLACK = { botToken: TOKEN, signingSecret: SIGNING };
const MAIL = { host: "smtp.example.com", port: 587, user: "taskbay", from: "taskbay@example.com", fromName: "Taskbay", domains: ["example.com"] };

onEachDatabase("the settings of a channel", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>, store: ReturnType<typeof channelStore>, ada: PersonActor, logged: string[], started: Date;
  const received: Array<{ headers: IncomingHttpHeaders; body: string }> = [];
  const receiver = createServer(async (request, response) => { let body = ""; for await (const chunk of request) body += chunk; received.push({ headers: request.headers, body }); response.end("ok"); });
  let url: string;
  const settings = (allowed = ALLOWED) => createChannelSettings({ orm: w.orm, allowed });
  const page = (who = ada, allowed = ALLOWED) => readChannels(who, { orm: w.orm, allowed });
  const view = async (kind: ChannelKind, allowed = ALLOWED) => (await page(ada, allowed)).channels.find((channel) => channel.kind === kind)!;
  const stored = (kind: ChannelKind) => store.run((channels) => channels.find(w.org, kind));
  const opened = async (kind: ChannelKind) => { const channel = (await stored(kind))!; return channel.secret && new VaultSecretBox().open(channelSecretPlace(channel), channel.secret); };
  const save = (kind: ChannelKind, config: Json, secret: Json | undefined, version: number | null) => settings().save(ada, kind, { config, secret, version });
  const refusal = (work: Promise<unknown>) => work.then(() => "done", (error: { status?: number; message: string }) => [error.status, error.message]);
  const trail = async () => (await w.orm.em.fork().find(SecurityAuditEntity, { action: { $like: "channel.%" }, createdAt: { $gte: started } }, { orderBy: { createdAt: "asc" } })).map(({ action, actorUserId, dataJson }) => [action, actorUserId === ada.userId, dataJson]);
  const state = (kind: ChannelKind, to: string) => store.sql("update channels set state = ? where kind = ?", [to, kind]);

  beforeAll(async () => {
    ({ world: w, close } = await open()); store = channelStore(w.orm, w.org); ada = w.admin;
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(receiver.address() as { port: number }).port}/hook/with-a-path`;
  }, 120_000);
  afterAll(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); receiver.closeAllConnections(); await new Promise((resolve) => receiver.close(resolve)); await close?.(); });
  beforeEach(async () => {
    for (const [name, value] of Object.entries({ A2A_CHANNELS: "webhook", A2A_AUTH_ORIGIN: "http://127.0.0.1:3000", A2A_AUTH_MODE: "oidc", A2A_VAULT_KEYS: JSON.stringify({ k: "ab".repeat(32) }), A2A_VAULT_ACTIVE_KEY: "k", A2A_ALLOWED_AGENT_ORIGINS: "",
      A2A_NOTIFY_WEBHOOK_URL: "", A2A_NOTIFY_WEBHOOK_SECRET: "", A2A_PUSH_CALLBACK_ORIGIN: "", A2A_APPROVAL_SELF_REVIEW: "" })) vi.stubEnv(name, value);
    resetNotificationChannelForTests();
    for (const table of ["channel_deliveries", "channel_accounts", "channels"]) await store.sql(`delete from ${table}`);
    await w.orm.em.fork().nativeDelete(OutboxMessageEntity, {});
    received.length = 0; logged = []; started = new Date();
    for (const method of ["log", "info", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation((...words: unknown[]) => { logged.push(words.map(String).join(" ")); });
  });

  describe("saving", () => {
    it("turns a webhook on at once, and shows, logs and records no secret", async () => {
      const saved = await save("webhook", { url }, { key: KEY }, null);
      expect(saved).toMatchObject({ state: "on", version: 1, checkAt: null });
      expect(await opened("webhook")).toEqual({ key: KEY });
      expect(await view("webhook")).toMatchObject({ state: "on", source: "database", config: { url }, hasSecret: true, problem: null, version: 1 });
      // The path of a webhook is often a key of its own, so the trail names the server only.
      expect(await trail()).toEqual([["channel.saved", true, { channel: "webhook", changes: { url: { from: null, to: new URL(url).origin } }, secrets: ["key"], turnedOn: true }]]);
    });
    it("has a worker check everything else first", async () => {
      await save("slack", { publicOrigin: "https://taskbay.example.com" }, SLACK, null); await save("email", MAIL, { password: PASSWORD }, null);
      expect([await view("slack"), await view("email")]).toMatchObject([{ state: "checking", hasSecret: true, receivesAt: expect.stringMatching(/^https:\/\/taskbay\.example\.com\/api\/webhooks\/channels\/[\da-f-]{36}$/) }, { state: "checking", hasSecret: true, receivesAt: null, emailHosts: ALLOWED.emailHosts }]);
      const due = await store.run((channels) => channels.claimCheck(["slack", "email"], new Date(), new Date(Date.now() + 60_000)));
      expect(due?.state).toBe("checking");
      const all = JSON.stringify([await page(), await trail(), logged, await store.sql("select * from channels")]);
      for (const secret of SECRETS) expect(all).not.toContain(secret);
    });
    it("gives Slack its address before there is a secret, and stays off until every secret is there", async () => {
      expect(await save("slack", {}, undefined, null)).toMatchObject({ state: "off", secret: null });
      const first = await view("slack");
      expect(first).toMatchObject({ state: "off", hasSecret: false, version: 1, receivesAt: `http://127.0.0.1:3000/api/webhooks/channels/${first.id}` });
      expect(await save("slack", {}, { botToken: TOKEN }, 1)).toMatchObject({ state: "off" });
      // The setup goes on, also while one of them is still missing.
      expect(await save("slack", { publicOrigin: "https://taskbay.example.com" }, { botToken: "" }, 2)).toMatchObject({ state: "off", id: first.id });
      expect(await view("slack")).toMatchObject({ hasSecret: false });
      expect(await save("slack", { publicOrigin: "https://taskbay.example.com" }, { signingSecret: SIGNING }, 3)).toMatchObject({ state: "checking" });
      expect(await opened("slack")).toEqual(SLACK);
      expect((await trail()).map(([, , data]) => (data as Json).turnedOn ?? false)).toEqual([false, false, false, true]);
    });
    it("names the field of a mistake and never what was typed", async () => {
      expect(await refusal(save("slack", { publicOrigin: KEY }, { botToken: KEY }, null))).toEqual([400, expect.stringMatching(/^publicOrigin: /)]);
      expect(await refusal(save("slack", {}, { botToken: PASSWORD, signingSecret: "short" }, null))).toEqual([400, expect.stringContaining("botToken: This starts with xoxb-")]);
      for (const [config, secret] of [[{ [TOKEN]: 1 }, {}], [{}, { [TOKEN]: 1 }]] as Array<[Json, Json]>) expect(await refusal(save("slack", config, secret, null))).toEqual([400, "settings: There is a name that is not known here."]);
      vi.stubEnv("A2A_ALLOWED_AGENT_ORIGINS", "https://agents.example.com");
      expect(await refusal(save("webhook", { url }, { key: KEY }, null))).toEqual([400, expect.stringMatching(/^url: .*A2A_ALLOWED_AGENT_ORIGINS/)]);
      expect(await page()).toMatchObject({ channels: [{ state: "not_set_up" }, { state: "not_set_up" }, { state: "not_set_up" }, { state: "not_set_up" }] });
    });

    it("refuses whoever opened the form before somebody else saved", async () => {
      await save("email", MAIL, { password: PASSWORD }, null);
      await save("email", { ...MAIL, fromName: "First" }, undefined, 1);
      for (const version of [1, null, 3]) expect(await refusal(save("email", { ...MAIL, fromName: "Second" }, undefined, version))).toEqual([409, expect.stringContaining("Somebody else changed this channel")]);
      expect(await view("email")).toMatchObject({ version: 2, config: { fromName: "First" } });
    });
    it("lets one of two win who save at the same moment, and tells the other", async () => {
      for (let round = 0; round < 5; round++) {
        const version = (await stored("email"))?.version ?? null, names = ["One", "Two"].map((name) => `${name} ${round}`);
        const answers = await Promise.all(names.map((fromName) => refusal(save("email", { ...MAIL, fromName }, { password: PASSWORD }, version))));
        expect(answers.map(String).sort(), String(version)).toEqual([expect.stringContaining("409,Somebody else"), "done"]);
        expect((await view("email")).config.fromName).toBe(names[answers.indexOf("done")]);
      }
    });

    it("tells whoever is a moment later when two set up a channel for the first time", async () => {
      let release = () => {}; const held = new Promise<void>((resolve) => { release = resolve; });
      const first = store.run(async (channels) => { await channels.save(store.newChannel("email", { config: { ...MAIL, fromName: "First" } })); await held; });
      await pause(100);
      // On PostgreSQL this finds no channel, and then waits for the other one with its own.
      const second = refusal(save("email", MAIL, { password: PASSWORD }, null));
      await pause(300); release(); await first;
      expect(await second).toEqual([409, expect.stringContaining("Somebody else changed this channel")]);
      expect((await view("email")).config.fromName).toBe("First"); expect(await trail()).toEqual([]);
    });

    it.each<[string, ChannelKind, Json, Json, Json, string]>([
      ["another mail server", "email", MAIL, { password: PASSWORD }, { host: "smtp.example.net" }, "password"], ["another port", "email", MAIL, { password: PASSWORD }, { port: 465 }, "password"],
      ["another user", "email", MAIL, { password: PASSWORD }, { user: "somebody" }, "password"], ["another address", "webhook", { url: "http://127.0.0.1:9/a" }, { key: KEY }, { url: "http://127.0.0.1:9/b" }, "key"],
    ])("asks for the secret again with %s, and then uses only the new one", async (_what, kind, config, secret, change, name) => {
      await save(kind, config, secret, null);
      expect(await refusal(save(kind, { ...config, ...change }, {}, 1))).toEqual([400, `${name}: Type it again. A stored one is never sent to another place.`]);
      expect(await stored(kind)).toMatchObject({ config, version: 1 });
      await save(kind, { ...config, ...change }, { [name]: "another secret ".padEnd(40, "x") }, 1);
      expect(await opened(kind)).toEqual({ [name]: "another secret ".padEnd(40, "x") });
    });
    it("asks for it again also while the channel is off, and forgets a password that nobody needs", async () => {
      await save("email", MAIL, { password: PASSWORD }, null); await state("email", "off");
      expect(await refusal(save("email", { ...MAIL, host: "smtp.example.net" }, undefined, 1))).toMatchObject([400, expect.stringContaining("password")]);
      expect(await save("email", { ...MAIL, user: "" }, undefined, 1)).toMatchObject({ state: "checking", secret: null });
    });
    it("keeps a secret that is left empty, and what the check found", async () => {
      await save("slack", {}, SLACK, null);
      await store.run((channels, em) => em.getConnection().execute("update channels set heard_at = now(), problem = 'no_answer', failures = 3", [], "all", em.getTransactionContext()));
      await store.run(async (channels) => channels.setState((await channels.find(w.org, "slack"))!, ["checking"], "on", { found: { teamId: "T1", teamName: "Acme" } }, new Date()));
      const sealed = (await stored("slack"))!.secret, sent = (await view("slack")).config;
      expect(await save("slack", sent as Json, { botToken: "", signingSecret: "" }, 1)).toMatchObject({ state: "checking", secret: sealed, heardAt: expect.any(Date), problem: null, failures: 0, config: { teamId: "T1", teamName: "Acme" } });
      // The same token again changes nothing either.
      expect((await save("slack", sent as Json, { botToken: TOKEN }, 2)).heardAt).not.toBeNull();
      expect((await trail()).slice(1)).toEqual([["channel.saved", true, { channel: "slack" }], ["channel.saved", true, { channel: "slack" }]]);
    });
    it.each<[string, Json, Json]>([["a secret", {}, { signingSecret: "another-signing-secret" }], ["the public address", { publicOrigin: "https://other.example.com" }, {}], ["the way of receiving", { receive: "connection" }, { appToken: "xapp-1" }]])(
      "makes the way in prove itself again after a change of %s", async (_what, config, secret) => {
        await save("slack", {}, SLACK, null); await store.sql("update channels set heard_at = now()");
        expect(await save("slack", config, secret, 1)).toMatchObject({ heardAt: null });
        expect(await opened("slack")).toEqual({ ...SLACK, ...secret });
      });
    it("does not stop a channel that works because a new setting is not complete", async () => {
      await save("slack", {}, SLACK, null); await state("slack", "on");
      expect(await refusal(save("slack", { receive: "connection" }, undefined, 1))).toEqual([400, "appToken: Enter it too."]);
      expect(await stored("slack")).toMatchObject({ state: "on", version: 1 });
    });
    it("says so when the stored secret cannot be opened, and takes a new one", async () => {
      await save("webhook", { url }, { key: KEY }, null);
      vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ n: "cd".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "n");
      expect(await view("webhook")).toMatchObject({ state: "broken", problem: "secret_unreadable", hasSecret: true });
      expect(await refusal(save("webhook", { url }, undefined, 1))).toEqual([400, "key: The stored one cannot be opened. Type it again."]);
      await save("webhook", { url }, { key: KEY }, 1);
      expect(await view("webhook")).toMatchObject({ state: "on", problem: null });
    });
    it("is not impressed by a late answer about the settings of before", async () => {
      const before = await save("slack", {}, SLACK, null);
      await save("slack", {}, { botToken: "xoxb-a-new-token" }, 1);
      expect(await store.run((channels) => channels.setState(before, ["checking", "on"], "broken", { problem: "login_refused" }, new Date()))).toBe(false);
      expect(await view("slack")).toMatchObject({ state: "checking", problem: null });
    });
    it("leaves closed what the operator does not open", async () => {
      const none = { ...ALLOWED, webhook: false, slack: false, emailHosts: [] };
      for (const kind of ["slack", "teams", "email", "webhook"] as const)
        expect(await refusal(settings(none).save(ada, kind, { config: {}, secret: {}, version: null })), kind).toEqual([409, expect.stringContaining("not allowed on this installation")]);
      expect(await refusal(save("email", { ...MAIL, host: "internal.example.com" }, { password: PASSWORD }, null))).toEqual([400, "host: This mail server is not allowed on this installation."]);
      expect(await page(ada, none)).toMatchObject({ anyAllowed: false, channels: [{ allowed: false }, { allowed: false }, { allowed: false }, { allowed: false }] });
    });
  });

  describe("check now, turn off and forget", () => {
    /** A Slack channel that works, with bob linked and a card of an open approval in his conversation. */
    const working = async () => {
      await save("slack", {}, SLACK, null); await state("slack", "on"); await store.sql("update channels set check_at = now() + interval '15 minutes'");
      const slack = (await stored("slack"))!, accountId = await store.linked(slack.id, w.bob.membershipId, "U-BOB");
      const request = (await w.start(w.alice, `settings-${randomUUID()}`))!;
      await store.run((channels) => channels.plan([store.card({ channelId: slack.id, accountId }, request.id)], new Date()));
      const at = new Date(Date.now() + 1000);
      const [card] = await store.run((channels) => channels.claim("slack", "worker", at, new Date(at.getTime() + 60_000), { pace: { postMs: 0, updateMs: 0 }, notices: 1 }));
      await store.run((channels) => channels.settle("worker", card!, { row: { status: "sent", shown: "x", message: { conversation: "D-U-BOB", message: "1" } } }, at));
      return slack;
    };

    it("asks a worker at once, and a channel that works goes on meanwhile", async () => {
      const slack = await working(), due = () => store.run((channels) => channels.claimCheck(["slack"], new Date(), new Date(Date.now() + 60_000)));
      expect(await due()).toBeUndefined();
      for (const [was, becomes] of [["on", "on"], ["waiting", "waiting"], ["broken", "checking"], ["checking", "checking"]] as const) {
        await state("slack", was); await settings().check(ada, "slack");
        expect(await due(), was).toMatchObject({ state: becomes, version: slack.version });
      }
      expect(await trail(), "nothing was changed").toHaveLength(1);
    });
    it("turns on again what was turned off, but nothing that is not finished", async () => {
      expect(await refusal(settings().check(ada, "slack"))).toEqual([409, "Set it up first."]);
      await save("slack", {}, { botToken: TOKEN }, null);
      expect(await refusal(settings().check(ada, "slack"))).toEqual([409, "Finish the setup first: a secret is missing."]);
      await save("slack", {}, { signingSecret: SIGNING }, 1); await state("slack", "off");
      await settings().check(ada, "slack");
      expect(await stored("slack")).toMatchObject({ state: "checking", version: 3 });
      await save("webhook", { url }, { key: KEY }, null); await settings().turnOff(ada, "webhook"); await settings().check(ada, "webhook");
      expect(await view("webhook")).toMatchObject({ state: "on", version: 3 });
      expect((await trail()).at(-1)).toEqual(["channel.saved", true, { channel: "webhook", turnedOn: true }]);
    });

    it("takes the buttons off the cards before Slack is off, and turns a webhook off at once", async () => {
      const slack = await working();
      expect(await view("slack")).toMatchObject({ linked: 1, openCards: 1, waiting: 0 });
      await settings().turnOff(ada, "slack"); await settings().turnOff(ada, "slack");
      expect(await view("slack")).toMatchObject({ state: "closing", waiting: 1 });
      expect(await store.run((channels) => channels.claimCheck(["slack"], new Date(), new Date(Date.now() + 60_000))), "a worker ends it").toMatchObject({ id: slack.id });
      for (const again of [() => settings().check(ada, "slack"), () => save("slack", {}, undefined, 2)]) expect(await refusal(again())).toMatchObject([409, expect.stringContaining("still being turned off")]);
      expect(await refusal(settings().forget(ada, "slack"))).toEqual([409, "Turn it off first."]);
      await save("webhook", { url }, { key: KEY }, null); await settings().turnOff(ada, "webhook");
      expect(await view("webhook")).toMatchObject({ state: "off" });
      expect((await trail()).filter(([action]) => action === "channel.turned_off")).toEqual([["channel.turned_off", true, { channel: "slack" }], ["channel.turned_off", true, { channel: "webhook" }]]);
    });
    it("needs no worker to turn off what the operator does not allow any more, and nobody is left with a secret", async () => {
      await working(); const none = { ...ALLOWED, slack: false };
      expect(await view("slack", none)).toMatchObject({ allowed: false, state: "on", openCards: 1 });
      await settings(none).turnOff(ada, "slack");
      expect(await view("slack", none)).toMatchObject({ state: "off", openCards: 1 });
      await settings(none).forget(ada, "slack");
      expect(await stored("slack")).toMatchObject({ secret: null, config: {} });
      // One that was being turned off when the operator closed it.
      await save("email", MAIL, { password: PASSWORD }, null); await settings().turnOff(ada, "email");
      const without = { ...ALLOWED, emailHosts: ["smtp.example.net"] };
      expect((await view("email", without)).state).toBe("closing");
      await settings(without).turnOff(ada, "email");
      expect((await view("email", without)).state).toBe("off");
    });
    it("forgets settings, secrets and links, and starts again from nothing", async () => {
      await working(); await state("slack", "off");
      await settings().forget(ada, "slack"); await settings().forget(ada, "slack");
      const { id, version } = (await stored("slack"))!;
      expect(await stored("slack")).toMatchObject({ secret: null, config: {}, heardAt: null });
      expect(await view("slack")).toMatchObject({ state: "not_set_up", linked: 0, openCards: 0, hasSecret: false, config: {}, version });
      expect((await trail()).at(-1)).toEqual(["channel.forgotten", true, { channel: "slack", links: 1 }]);
      expect(await save("slack", {}, SLACK, version)).toMatchObject({ id, state: "checking" });
    });
  });

  it("is for administrators only, whoever calls", async () => {
    await save("slack", {}, SLACK, null);
    const foreign = await createPersistenceRepositories(w.orm.em.fork()).organizations.getOrCreate({ id: randomUUID(), slug: "foreign", name: "Foreign", createdAt: new Date(), updatedAt: new Date() });
    const person = async (subject: string, role: "admin" | "viewer", organizationId = w.org) => personActor(await provisionIdentity(w.orm.em.fork(), { issuer: "https://idp.test", subject, displayName: subject, organizationId, role }), "web");
    const calls = (who: PersonActor) => [readChannels(who, { orm: w.orm, allowed: ALLOWED }), readNotSent(who, "slack", { orm: w.orm }), settings().save(who, "slack", { config: {}, secret: SLACK, version: 1 }),
      settings().check(who, "slack"), settings().turnOff(who, "slack"), settings().forget(who, "slack")].map((call) => refusal(call));
    const demoted = await person("demoted", "admin"), gone = await person("gone", "admin");
    await w.orm.em.fork().nativeUpdate(MembershipEntity, { id: demoted.membershipId }, { role: "operator" }); await w.orm.em.fork().nativeUpdate(MembershipEntity, { id: gone.membershipId }, { enabled: false });
    for (const [who, status] of [[w.alice, 403], [await person("viewer", "viewer"), 403], [demoted, 403], [gone, 401]] as const)
      for (const answer of await Promise.all(calls(who))) expect(answer, who.displayName).toMatchObject([status, expect.any(String)]);
    // Somebody else's administrator finds only their own channels, and there are none.
    const other = await person("other", "admin", foreign.id);
    expect(await readChannels(other, { orm: w.orm, allowed: ALLOWED })).toMatchObject({ channels: [{ id: null }, { id: null }, { id: null }, { id: null }] });
    await settings().turnOff(other, "slack"); await settings().forget(other, "slack");
    // An actor that says it belongs here does not become one.
    const pretends = personActor({ ...other, organizationId: w.org }, "web");
    for (const answer of await Promise.all(calls(pretends))) expect(answer).toMatchObject([401, expect.any(String)]);
    expect(await stored("slack")).toMatchObject({ state: "checking", version: 1 });
  });

  it("lists what was not sent, and to whom", async () => {
    await save("slack", {}, SLACK, null); await state("slack", "on");
    const slack = (await stored("slack"))!, accountId = await store.linked(slack.id, w.bob.membershipId, "U-BOB"), request = (await w.start(w.alice, `lost-${randomUUID()}`))!;
    await store.run((channels) => channels.plan([store.card({ channelId: slack.id, accountId }, request.id)], new Date()));
    await store.sql("update channel_deliveries set status = 'failed', error_code = 'message_refused'");
    expect(await readNotSent(ada, "slack", { orm: w.orm })).toEqual([{ id: expect.any(String), person: "bob", what: request.title, errorCode: "message_refused", at: expect.any(String) }]);
    expect(await view("slack")).toMatchObject({ notSent: 1 });
    expect([await readNotSent(ada, "email", { orm: w.orm }), await refusal(readNotSent(ada, "webhook", { orm: w.orm }))]).toMatchObject([[], [404, expect.any(String)]]);
  });
  it("notices that no worker takes up the work", async () => {
    await save("slack", {}, SLACK, null); await save("webhook", { url }, { key: KEY }, null);
    expect((await page()).unattended).toEqual([]);
    await store.sql("update channels set check_at = now() - interval '61 seconds' where kind = 'slack'");
    expect((await page()).unattended).toEqual(["slack"]);
    expect((await page(ada, { ...ALLOWED, slack: false })).unattended, "nobody should").toEqual([]);
    await store.run((channels) => channels.claimCheck(["slack"], new Date(), new Date(Date.now() + 60_000)));
    expect((await page()).unattended).toEqual([]);
  });
  it("names the agents whose approvals reach nobody outside, because too many people would get them", async () => {
    await save("slack", {}, SLACK, null);
    expect((await page()).largeAudiences).toEqual([]);
    const em = () => w.orm.em.fork(), crowd: string[] = [];
    for (let index = 0; index < 26; index++) {
      const { membershipId } = await provisionIdentity(em(), { issuer: "https://idp.test", subject: `crowd-${index}`, displayName: `Crowd ${index}`, organizationId: w.org, role: "operator" });
      await em().transactional((tx) => createGrant(tx, ada, { subjectType: "membership", subjectId: membershipId, agentId: w.agentId, skillId: null, permission: "operate" }));
      crowd.push(membershipId);
    }
    const quiet = await w.another();
    // An administrator, three operators and the crowd. The other agent has an administrator and three operators.
    expect((await page()).largeAudiences).toEqual([{ agentId: w.agentId, name: "Agent", people: 30 }]);
    const team = async (members: string[], enabled = true) => { const id = randomUUID(); await em().insert(TeamEntity, { id, organizationId: w.org, name: id, enabled });
      for (const membershipId of members) await em().insert(TeamMembershipEntity, { id: randomUUID(), teamId: id, membershipId });
      await em().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, { approvalTeamId: id }, new Date())); };
    await team(crowd.slice(0, 2)); expect((await page()).largeAudiences).toEqual([]);
    await team(crowd); expect((await page()).largeAudiences).toMatchObject([{ people: 26 }]);
    await team(crowd.slice(0, 2), false); expect((await page()).largeAudiences, "a team that is turned off counts as none").toMatchObject([{ people: 30 }]);
    await state("slack", "off"); expect((await page()).largeAudiences, "nothing is sent outside at all").toEqual([]);
    expect(quiet.agentId).not.toBe(w.agentId);
    for (const id of crowd) await em().nativeUpdate(MembershipEntity, { id }, { enabled: false });
  });

  describe("the webhook", () => {
    const environment = () => { vi.stubEnv("A2A_NOTIFY_WEBHOOK_URL", url); vi.stubEnv("A2A_NOTIFY_WEBHOOK_SECRET", KEY); vi.stubEnv("A2A_NOTIFY_WEBHOOK_ORGANIZATION", "local"); resetNotificationChannelForTests(); };
    const fanOut = async () => { const fanout = createNotificationFanout({ orm: w.orm }); while (await fanout.runOne()) { /* All of them. */ } };
    const deliver = async () => { const delivery = createNotificationDelivery({ orm: w.orm }); let sent = 0; while (await delivery?.runOne()) sent++; return sent; };
    const queue = () => w.orm.em.fork().find(OutboxMessageEntity, { topic: WEBHOOK_TOPIC }, { orderBy: { createdAt: "asc" } });
    /** Puts one notification into the queue for the webhook, as the fan-out does. */
    const queued = async (id: string) => { const now = new Date(); await createPersistenceRepositories(w.orm.em.fork()).outbox.enqueue({ id: randomUUID(), organizationId: w.org, topic: WEBHOOK_TOPIC, aggregateType: "notification", aggregateId: id, payloadJson: { notificationId: id },
      status: "pending", availableAt: now, attempts: 0, leaseOwner: null, leaseUntil: null, lastError: null, createdAt: now, processedAt: null }); };

    it("sends the same bytes whether its settings come from the environment or from the browser", async () => {
      const em = w.orm.em.fork(), id = randomUUID(), now = new Date();
      await em.insert(NotificationEntity, { id, organizationId: w.org, kind: "approval.requested", taskId: null, subjectId: null, actorUserId: null, title: "Approval needed", body: "“Zahlung an Jürgen” from Ägent 🧾", link: `/approvals/${id}`, createdAt: now });
      for (const membershipId of [w.bob.membershipId, w.carol.membershipId]) await em.insert(NotificationRecipientEntity, { id: randomUUID(), organizationId: w.org, notificationId: id, membershipId, readAt: null, createdAt: now });
      // The time is part of the signature, so both are sent at the same one.
      vi.useFakeTimers({ toFake: ["Date"], now });
      try {
        environment(); await queued(id); expect(await deliver()).toBe(1);
        vi.stubEnv("A2A_NOTIFY_WEBHOOK_URL", ""); vi.stubEnv("A2A_NOTIFY_WEBHOOK_SECRET", ""); resetNotificationChannelForTests();
        await save("webhook", { url }, { key: KEY }, null); await queued(id); expect(await deliver()).toBe(1);
      } finally { vi.useRealTimers(); }
      const [fromEnvironment, fromBrowser] = received;
      expect(fromBrowser).toEqual(fromEnvironment);
      expect(fromEnvironment!.headers["x-agent-taskbay-signature"]).toMatch(/^v1=[\da-f]{64}$/);
      expect(JSON.parse(fromBrowser!.body)).toMatchObject({ organization: "local", link: `http://127.0.0.1:3000/approvals/${id}`, recipients: ["bob", "carol"] });
    });
    it("follows the operator's variables while they are set, whatever is stored", async () => {
      await save("webhook", { url: "http://127.0.0.1:9/elsewhere" }, { key: "k".repeat(40) }, null);
      const before = await stored("webhook");
      environment();
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect([await deliver(), received.length]).toEqual([1, 1]);
      expect(await view("webhook")).toMatchObject({ id: null, state: "on", source: "environment", allowed: true, config: { host: new URL(url).host }, version: null });
      expect(JSON.stringify(await page())).not.toContain("with-a-path");
      for (const change of [save("webhook", { url }, { key: KEY }, 1), settings().check(ada, "webhook"), settings().turnOff(ada, "webhook"), settings().forget(ada, "webhook")])
        expect(await refusal(change)).toEqual([409, "The webhook is set by environment variables on the server. It can only be changed there."]);
      expect(await stored("webhook")).toEqual(before);
      // They win also when they are wrong, or meant for another organization.
      vi.stubEnv("A2A_NOTIFY_WEBHOOK_SECRET", "short"); resetNotificationChannelForTests();
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect([await view("webhook"), await queue(), createNotificationDelivery({ orm: w.orm })]).toMatchObject([{ state: "broken", source: "environment", config: {} }, [{ status: "processed" }], undefined]);
      environment(); vi.stubEnv("A2A_NOTIFY_WEBHOOK_ORGANIZATION", "another"); resetNotificationChannelForTests();
      expect(await view("webhook")).toMatchObject({ state: "off", source: "environment" });
      expect(await channelStatus(ada, { orm: w.orm })).toMatchObject({ configured: true, enabledForOrganization: false });
    });
    it("sends what administrators set up, each notification by the settings of then", async () => {
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect(await queue(), "there was none yet").toEqual([]);
      await save("webhook", { url }, { key: KEY }, null);
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect(await view("webhook")).toMatchObject({ waiting: 1 });
      expect([await deliver(), received.length]).toEqual([1, 1]);
      expect(await channelStatus(ada, { orm: w.orm })).toMatchObject({ configured: true, enabledForOrganization: true, host: new URL(url).host, counts: { pending: 0, delivered: 1, failed: 0 } });
      // Turned off with one in the queue: it is given up, and nobody counts it as sent.
      await sendTestNotification(ada, { orm: w.orm }); await fanOut(); await settings().turnOff(ada, "webhook");
      expect([await deliver(), received.length]).toEqual([1, 1]);
      expect(await view("webhook")).toMatchObject({ state: "off", waiting: 0, notSent: 1 });
      expect((await queue()).at(-1)).toMatchObject({ status: "failed", lastError: "The webhook was turned off before this was sent." });
      await settings().check(ada, "webhook"); vi.stubEnv("A2A_CHANNELS", "");
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect(await queue(), "the operator does not allow it any more").toHaveLength(2);
    });
    it("sends nothing to an address that the operator took off the list, and says so", async () => {
      await save("webhook", { url }, { key: KEY }, null); vi.stubEnv("A2A_ALLOWED_AGENT_ORIGINS", "https://agents.example.com");
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect([await queue(), await view("webhook")]).toMatchObject([[], { allowed: false, state: "on" }]);
      await settings().turnOff(ada, "webhook");
      expect(await refusal(settings().check(ada, "webhook"))).toEqual([400, expect.stringContaining("A2A_ALLOWED_AGENT_ORIGINS")]);
      await settings().forget(ada, "webhook"); expect(await view("webhook")).toMatchObject({ allowed: true, state: "not_set_up" });
    });
    it("tells people in the app also when the key cannot be opened, and tries again", async () => {
      await save("webhook", { url }, { key: KEY }, null);
      vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ n: "cd".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "n");
      await sendTestNotification(ada, { orm: w.orm }); await fanOut();
      expect(await deliver()).toBe(1);
      expect(await queue()).toMatchObject([{ status: "pending", attempts: 1, lastError: "Delivery failed; retry scheduled." }]);
      expect(received).toEqual([]);
    });
    it("asks the database for nothing but the list while nobody has set one up", async () => {
      const delivery = createNotificationDelivery({ orm: w.orm })!, asked = vi.spyOn(w.orm.em.getConnection() as unknown as { logQuery(query: string): void }, "logQuery");
      await delivery.runOne();
      const once = asked.mock.calls.length;
      expect(asked.mock.calls.map(([query]) => query).join()).toContain("channels");
      for (let pass = 0; pass < 20; pass++) expect(await delivery.runOne()).toBe(false);
      expect(asked).toHaveBeenCalledTimes(once);
    });
  });
});
