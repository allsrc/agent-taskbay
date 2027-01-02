import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Failed } from "../../application/ports/channels";
import type { Json } from "../../domain/channel-model";
import { channelAdapterContract, PLATFORM_TEXT, sampleCard, sampleNotice } from "../testing/channel-contract";
import { fakeSlack, type FakeSlack } from "./fake-slack.test.support";

channelAdapterContract("Slack", fakeSlack);

describe("Slack", () => {
  let h: FakeSlack, logged: string[];
  const signal = () => new AbortController().signal;
  beforeEach(async () => { logged = []; vi.spyOn(console, "warn").mockImplementation((...words: unknown[]) => { logged.push(format(...words)); }); h = await fakeSlack(); });
  afterEach(async () => { vi.restoreAllMocks(); await h.close(); });
  const notify = () => h.adapter.notify(h.channel, h.address, [sampleNotice()], signal());
  const check = (config = h.channel.config) => h.adapter.check({ ...h.channel, config }, signal());
  const locate = (who: string) => h.adapter.locate(h.channel, who, signal());
  const asked = () => h.slack.requests.map(({ method }) => method);

  it("asks with a form, and the token stands only where a token belongs", async () => {
    await check(); await locate(h.who); await locate("U0DANA"); await notify();
    const sent = await h.adapter.chat!.post(h.channel, h.address, sampleCard(h.adapter), signal());
    if (sent.kind !== "sent") throw new Error("Not sent.");
    await h.adapter.chat!.update(h.channel, sent.message!, sampleCard(h.adapter, { edition: 2 }), signal());
    expect(asked()).toEqual(["auth.test", "bots.info", "users.lookupByEmail", "conversations.open", "users.info", "conversations.open", "chat.postMessage", "chat.postMessage", "chat.update"]);
    for (const { verb, headers, body } of h.slack.requests) expect([verb, headers["content-type"], headers.authorization, body.includes("xoxb-")]).toEqual(["POST", "application/x-www-form-urlencoded", `Bearer ${String(h.channel.secret.botToken)}`, false]);
    const [, , find, open, , , , post, update] = h.slack.requests.map(({ args }) => args);
    expect([find, open]).toEqual([{ email: "dana@example.com" }, { users: "U0DANA" }]);
    // No previews of links, and always both parts: what an update leaves out stays as it was.
    expect([Object.keys(post!).sort(), post!.unfurl_links, post!.unfurl_media, Object.keys(update!).sort()]).toEqual([["blocks", "channel", "parse", "text", "unfurl_links", "unfurl_media"], "false", "false", ["blocks", "channel", "parse", "text", "ts"]]);
  });

  const LOGIN: Failed = { kind: "broken", code: "login_refused", checkShows: true }, FAULT: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: true };
  const ERRORS: Array<[Failed, string[]]> = [
    [{ kind: "later", afterMs: 30_000 }, ["ratelimited", "rate_limited"]], [FAULT, ["service_unavailable", "request_timeout", "internal_error", "fatal_error", "team_added_to_org", "org_login_required", "update_failed", "external_channel_migrating"]],
    [LOGIN, ["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type", "team_access_not_granted", "accesslimited", "two_factor_setup_required", "enterprise_is_restricted"]], [{ kind: "broken", code: "permission_missing", checkShows: true }, ["missing_scope"]],
    [{ kind: "broken", code: "permission_missing", checkShows: false }, ["messages_tab_disabled", "no_permission"]], [{ kind: "broken", code: "posting_forbidden", checkShows: false }, ["restricted_action", "ekm_access_denied", "message_limit_exceeded"]], [{ kind: "moved" }, ["channel_not_found"]],
    [{ kind: "unreachable", code: "person_gone" }, ["user_disabled", "is_archived", "app_access_restricted"]], [{ kind: "unreachable", code: "not_a_member" }, ["user_not_visible", "invalid_user_combination"]], [{ kind: "unreachable", code: "nobody_found" }, ["user_not_found", "users_not_found"]],
    [{ kind: "refused", code: "message_gone" }, ["message_not_found", "cant_update_message", "edit_window_closed", "is_inactive"]], [{ kind: "refused", code: "too_large" }, ["msg_too_long", "msg_blocks_too_long"]],
    // About one person or conversation, our fault, or something that Slack invented since. The last ones are names that every object has.
    [{ kind: "refused", code: "message_refused" }, ["access_denied", "invalid_blocks", "invalid_arguments", "something_new", "constructor", "__proto__"]],
  ];
  it.each(ERRORS.flatMap(([expected, names]) => names.map((name) => [name, expected] as const)))("knows what %s means, and leaves the name in the log", async (name, expected) => {
    h.slack.next(200, JSON.stringify({ ok: false, error: name }));
    expect(await notify()).toEqual(expected);
    expect(logged).toEqual([`[agent-taskbay] Slack refused chat.postMessage: 200 ${name}`]);
  });
  it("gives a change up when the message cannot be reached any more, whatever became of the conversation or the person", async () => {
    const sent = await h.adapter.chat!.post(h.channel, h.address, sampleCard(h.adapter), signal()), ref = sent.kind === "sent" ? sent.message! : undefined;
    const change = async (name: string) => { h.slack.next(200, JSON.stringify({ ok: false, error: name })); return h.adapter.chat!.update(h.channel, ref!, sampleCard(h.adapter, { edition: 2 }), signal()); };
    const before = asked().length, names = ["channel_not_found", "is_archived", "user_disabled", "message_not_found"];
    for (const name of names) expect(await change(name), name).toEqual({ kind: "refused", code: "message_gone" });
    expect(asked().slice(before), "nobody is looked for").toEqual(names.map(() => "chat.update"));
    for (const [name, answer] of [["token_revoked", LOGIN], ["internal_error", FAULT], ["restricted_action", { kind: "broken", code: "posting_forbidden", checkShows: false }], ["invalid_blocks", { kind: "refused", code: "message_refused" }]] as const) expect(await change(name), name).toEqual(answer);
  });
  it("leaves a sentence out of the log, also where the name of an error belongs", async () => {
    for (const error of [`${PLATFORM_TEXT} D0DANA`, "D0DANA", 7, null, undefined, "x".repeat(61)]) { h.slack.next(200, JSON.stringify({ ok: false, error })); expect(await notify()).toEqual({ kind: "refused", code: "message_refused" }); }
    expect(new Set(logged)).toEqual(new Set(["[agent-taskbay] Slack refused chat.postMessage: 200 (no name)"]));
  });
  it("waits as long as Slack says, and for a time of its own when Slack does not say", async () => {
    for (const [said, afterMs] of [["30", 30_000], ["1", 1000], [null, 30_000], ["soon", 30_000], ["0", 30_000], ["-5", 30_000], ["1e9", 30_000]] as const) { h.slack.retryAfter = said; h.platform.fail("wait"); expect(await notify(), String(said)).toEqual({ kind: "later", afterMs }); }
    h.slack.retryAfter = "12"; h.slack.next(429, "Too many requests");
    expect(await notify(), "without the name of an error").toEqual({ kind: "later", afterMs: 12_000 });
  });
  it("takes an answer that Slack did not write for none", async () => {
    for (const [status, body] of [[200, "<html>Sign in to the network</html>"], [403, "Forbidden"], [404, ""], [200, "null"], [200, "[]"], [200, "{}"], [200, '{"ok":"true"}'], [302, ""], [503, '{"ok":false,"error":"invalid_auth"}'], [200, '{"ok":true}'], [200, '{"ok":true,"channel":"D0DANA"}']] as const) {
      h.slack.next(status, body); expect(await notify(), `${status} ${body}`).toEqual(FAULT);
    }
    for (const body of ['{"ok":true}', '{"ok":true,"user":null}', '{"ok":true,"team_id":1}']) { h.slack.next(200, body); expect(await check(), body).toEqual(FAULT); h.slack.next(200, body); expect(await locate("U0DANA"), body).toEqual(FAULT); }
  });
  it("asks nobody without a token", async () => {
    for (const secret of [{}, { botToken: "" }, { botToken: null }] as Json[]) expect(await h.adapter.notify({ ...h.channel, secret }, h.address, [sampleNotice()], signal())).toEqual(LOGIN);
    expect(asked()).toEqual([]);
  });

  it("finds the workspace, the app and every right that it does not need", async () => {
    const found = { teamId: "T0ACME", teamName: "Acme", appId: "A0TASKBAY", botUserId: "U0BOT", extraScopes: [] as string[] };
    expect(await check()).toEqual({ kind: "ok", config: found });
    h.slack.scopes = ["im:history", "chat:write", "im:write", "users:read", "users:read.email", "files:read"];
    expect(await check()).toEqual({ kind: "ok", config: { ...found, extraScopes: ["im:history", "files:read"] } });
    h.slack.scopes = null;
    expect(await check(), "Slack did not say").toEqual({ kind: "ok", config: found });
    h.slack.login = { ...h.slack.login, team: "A\0cme" };
    expect(await check()).toEqual({ kind: "ok", config: { ...found, teamName: "A\uFFFDcme" } });
  });
  it("says that a right is missing, and which one in the log", async () => {
    h.slack.scopes = ["chat:write", "users:read"];
    expect(await check()).toEqual({ kind: "broken", code: "permission_missing", checkShows: true });
    expect(logged).toEqual(["[agent-taskbay] The app in Slack lacks the scopes im:write, users:read.email."]);
  });
  it("does not blame a person or a message when a check is refused", async () => {
    for (const name of ["access_denied", "something_new", "user_not_found", "channel_not_found"]) { h.slack.next(200, JSON.stringify({ ok: false, error: name })); expect(await check(), name).toEqual(LOGIN); }
    for (const [name, code] of [["no_permission", "permission_missing"], ["ekm_access_denied", "posting_forbidden"]]) { h.slack.next(200, JSON.stringify({ ok: false, error: name })); expect(await check(), "a check has shown it").toEqual({ kind: "broken", code, checkShows: true }); }
    h.slack.bot = { id: "B0OTHER" };
    expect(await check(), "the app cannot be found").toEqual(LOGIN);
  });

  it("links members of this workspace only, and opens no conversation with anybody else", async () => {
    const person = h.slack.users.U0DANA!;
    for (const [over, code] of [[{ deleted: true }, "person_gone"], [{ is_bot: true }, "not_a_member"], [{ is_restricted: true }, "not_a_member"], [{ is_ultra_restricted: true }, "not_a_member"], [{ is_stranger: true }, "not_a_member"],
      [{ team_id: "T0OTHER" }, "not_a_member"], [{ team_id: "T0OTHER", enterprise_user: { enterprise_id: "E0", teams: ["T0ACME", "T0OTHER"] } }, "not_a_member"], [{ team_id: undefined }, "not_a_member"]] as const) {
      h.slack.users.U0DANA = { ...person, ...over };
      for (const who of ["dana@example.com", "U0DANA"]) expect(await locate(who), JSON.stringify(over)).toEqual({ kind: "unreachable", code });
    }
    h.slack.users.U0DANA = { ...person, team_id: undefined };
    expect(await h.adapter.locate({ ...h.channel, config: {} }, "U0DANA", signal()), "before the first check").toEqual({ kind: "unreachable", code: "not_a_member" });
    expect(asked()).not.toContain("conversations.open");
  });
  it("names a person as Slack does", async () => {
    const person = h.slack.users.U0DANA!, label = async (over: object) => { h.slack.users.U0DANA = { ...person, ...over }; const found = await locate(" U0DANA\n"); return found.kind === "located" ? found.label : found; };
    expect([await label({}), await label({ profile: { real_name: "", display_name: "dana" }, real_name: "Dana" }), await label({ profile: { real_name: null, display_name: " dana " }, real_name: null }), await label({ profile: null, real_name: null }), await label({ profile: undefined, real_name: undefined, name: undefined })])
      .toEqual(["Dana Lee", "Dana", "dana", "u0dana", "U0DANA"]);
    expect(await label({ profile: { real_name: `\0${"x".repeat(300)}` } })).toBe(`\uFFFD${"x".repeat(199)}`);
  });

  it("reads the press on a real card, and not the one that only opens a link", async () => {
    const sent = await h.adapter.chat!.post(h.channel, h.address, sampleCard(h.adapter), signal());
    if (sent.kind !== "sent" || !sent.message) throw new Error("Not sent.");
    const receive = (action: string) => h.adapter.chat!.receive(h.channel, h.slack.sign(h.slack.payload(sent.message!, action, { reason: "Too much" })), new Date());
    expect([await receive("reject"), await receive("open")]).toEqual([expect.objectContaining({ kind: "click", approve: false, reason: "Too much", revision: 2 }), { kind: "ignored" }]);
    expect(h.adapter.chat!.acknowledge({ kind: "ignored" })).toEqual({ status: 200, body: null });
  });
});
