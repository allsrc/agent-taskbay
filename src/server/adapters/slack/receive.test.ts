import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { InboundRefused, type SignedRequest } from "../../application/ports/channels";
import type { Json } from "../../domain/channel-model";
import { MAX_REASON } from "./card";
import { readBody, readPayload, signed } from "./receive";

/** The secret of the example in Slack's documentation. The first line is that example, the others were made with the same rule. */
const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const VECTORS: ReadonlyArray<readonly [what: string, time: number, signature: string, body: string]> = [
  ["published by Slack", 1531420618, "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503",
    "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c"],
  ["a press", 1700000002, "v0=334445b181e254cdec53e0fae7d1e9496d062ed157d57457d9c931733c369ddd",
    "payload=%7B%22type%22%3A%22block_actions%22%2C%22api_app_id%22%3A%22A0000000001%22%2C%22team%22%3A%7B%22id%22%3A%22T0000000001%22%2C%22domain%22%3A%22example%22%7D%2C%22user%22%3A%7B%22id%22%3A%22U0000000001%22%2C%22username%22%3A%22approver%22%2C%22team_id%22%3A%22T0000000001%22%7D%2C%22container%22%3A%7B%22type%22%3A%22message%22%2C%22message_ts%22%3A%221700000000.000100%22%2C%22channel_id%22%3A%22D0000000001%22%2C%22is_ephemeral%22%3Afalse%7D%2C%22trigger_id%22%3A%22111.222.abcdef%22%2C%22response_url%22%3A%22https%3A%2F%2Fhooks.slack.com%2Factions%2FT0000000001%2F1%2Fabc%22%2C%22actions%22%3A%5B%7B%22type%22%3A%22button%22%2C%22action_id%22%3A%22approval.approve%22%2C%22block_id%22%3A%22approval.v1%22%2C%22value%22%3A%22apr_01%22%2C%22action_ts%22%3A%221700000001.000200%22%7D%5D%7D"],
  ["JSON", 1700000003, "v0=14f28c7847173d1515ee8ecf77c9f15fbcfff0885bd73584a9fa6a62c5d9f041",
    '{"token":"Jhj5dZrVaK7ZwHHjRyZWjbDl","challenge":"3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P","type":"url_verification"}'],
  ["text that is not ASCII", 1700000004, "v0=73e0a3c78997780e4d710ec594359023173b785e3e8170117245fa8f84d6b2c9",
    '{"type":"event_callback","event":{"type":"message","text":"café ✅"}}'],
];
const request = (time: string | null, signature: string | null, body: string | Uint8Array): SignedRequest => ({ header: (name) => name === "x-slack-request-timestamp" ? time : name === "x-slack-signature" ? signature : null, body: typeof body === "string" ? new TextEncoder().encode(body) : body });
const at = (seconds: number) => new Date(seconds * 1000);

describe("the signature", () => {
  it.each(VECTORS)("fits: %s", (_what, time, signature, body) => { expect(signed(request(String(time), signature, body), SECRET, at(time))).toBe(true); });

  const [, time, signature, body] = VECTORS[0]!;
  it("counts for five minutes, before and after", () => {
    expect([300, 301, -300, -301].map((later) => signed(request(String(time), signature, body), SECRET, at(time + later)))).toEqual([true, false, true, false]);
  });
  it.each<[what: string, request: SignedRequest, secret: unknown]>([
    ["one byte more", request(String(time), signature, `${body} `), SECRET],
    ["in capitals", request(String(time), signature.toUpperCase(), body), SECRET], ["without its version", request(String(time), signature.slice(3), body), SECRET], ["none", request(String(time), null, body), SECRET], ["empty", request(String(time), "", body), SECRET],
    ["no time", request(null, signature, body), SECRET], ["a time that is no number", request("NaN", signature, body), SECRET], ["another time", request(String(time + 1), signature, body), SECRET], ["a time with a sign", request(`+${time}`, signature, body), SECRET],
    ["another secret", request(String(time), signature, body), `${SECRET}6`], ["no secret", request(String(time), signature, body), undefined], ["a secret that is no text", request(String(time), signature, body), [SECRET]],
    // Anybody can make this one.
    ["an empty secret", request(String(time), `v0=${createHmac("sha256", "").update(`v0:${time}:${body}`).digest("hex")}`, body), ""],
  ])("does not fit: %s", (_what, sent, secret) => { expect(signed(sent, secret, at(time))).toBe(false); });
});

const KEY = "2f1c9d1e-6f0b-4b52-9b5e-0c2f6d6f0a11", CONFIG = { appId: "A0000000001", teamId: "T0000000001" };
/** A press on a card, as in the documentation, with fields that nobody here reads. */
const press = (over: Record<string, unknown> = {}) => ({
  type: "block_actions", team: { id: "T0000000001", domain: "example" }, user: { id: "U0000000001", username: "approver", team_id: "T0000000001" }, api_app_id: "A0000000001", token: "deprecated",
  container: { type: "message", message_ts: "1700000000.000100", channel_id: "D0000000001", is_ephemeral: false }, trigger_id: "111.222.abcdef", channel: { id: "D0000000001", name: "directmessage" },
  state: { values: { "v3.9": { reason: { type: "plain_text_input", value: "Too expensive" } } } }, response_url: "https://hooks.slack.com/actions/T0000000001/1/abc",
  actions: [{ type: "button", action_id: "reject", block_id: "v3.10", text: { type: "plain_text", text: "Reject", emoji: true }, value: `v1.${KEY}.2`, action_ts: "1700000001.000200" }], ...over });
const act = (over: Record<string, unknown>) => ({ actions: [{ ...press().actions[0]!, ...over }] });
const CLICK = { kind: "click", delivery: "U0000000001 D0000000001 1700000000.000100 reject 1700000001.000200", externalId: "U0000000001", clickKey: KEY, revision: 2, approve: false, reason: "Too expensive", message: { conversation: "D0000000001", message: "1700000000.000100" } };

describe("a press", () => {
  it.each<[what: string, over: Record<string, unknown>, expected?: object]>([
    ["as documented", {}], ["in the container that the documentation shows", { container: { type: "message_attachment", attachment_id: 1, message_ts: "1700000000.000100", channel_id: "D0000000001" } }],
    ["in a workspace of an organization", { enterprise: { id: "E0000000001", name: "Acme" }, is_enterprise_install: false }], ["with enterprise null", { enterprise: null }],
    ["of a person without a workspace", { user: { id: "U0000000001" } }], ["with fields that are new", { brand_new: { a: 1 }, user: { id: "U0000000001", team_id: "T0000000001", brand_new: [] } }],
    ["with nothing typed", { state: { values: { "v3.9": { reason: { type: "plain_text_input", value: null } } } } }, { reason: "" }], ["without what was typed", { state: undefined }, { reason: "" }], ["with a state that is something else", { state: [] }, { reason: "" }],
    ["beside another field", { state: { values: { a: { b: { type: "static_select", selected_option: null } }, c: { reason: { value: " Late " } } } } }, { reason: "Late" }],
    ["with text that a database cannot hold", { state: { values: { a: { reason: { value: "a\0b\uD800" } } } } }, { reason: "a\uFFFDb\uFFFD" }], ["with too much text", { state: { values: { a: { reason: { value: "x".repeat(5000) } } } } }, { reason: "x".repeat(MAX_REASON) }],
    ["on the other button", act({ action_id: "approve" }), { approve: true, delivery: CLICK.delivery.replace("reject", "approve") }],
  ])("is read %s", (_what, over, expected = {}) => { expect(readPayload(CONFIG, press(over))).toEqual({ ...CLICK, ...expected }); });

  it.each<[what: string, over: Record<string, unknown>]>([
    ["that only opens a link", act({ action_id: "open", value: undefined })], ["on the button of a test", act({ action_id: "probe", value: undefined })], ["on a button that is not ours", act({ action_id: "approval.approve", value: "apr_01" })],
    ["on something in a window", { type: "view_submission", container: undefined, actions: undefined }],
  ])("is nothing to do %s", (_what, over) => { expect(readPayload(CONFIG, press(over))).toEqual({ kind: "ignored" }); });

  const refusal = (run: () => unknown) => { try { run(); } catch (error) { return error instanceof InboundRefused ? error.status : error; } return "read"; };
  it.each<[what: string, over: Record<string, unknown>]>([
    ["for another app", { api_app_id: "A0000000002" }], ["from another workspace", { team: { id: "T0000000002" } }], ["of somebody from another workspace", { user: { id: "U0000000001", team_id: "T0000000002" } }],
    ["without a workspace, as for a whole organization", { team: null, enterprise: { id: "E0000000001" }, is_enterprise_install: true }], ["without a workspace at all", { team: undefined }],
    ["in a channel", { container: { type: "message", message_ts: "1700000000.000100", channel_id: "C0000000001" } }], ["in a group", { container: { type: "message", message_ts: "1700000000.000100", channel_id: "G0000000001" } }],
  ])("is refused %s", (_what, over) => { expect(refusal(() => readPayload(CONFIG, press(over)))).toBe(403); });
  it("is refused while the app or the workspace is not known", () => {
    for (const config of [{}, { appId: "", teamId: "" }, { appId: CONFIG.appId }, { teamId: CONFIG.teamId }] as Json[]) expect(refusal(() => readPayload(config, press())), JSON.stringify(config)).toBe(403);
    for (const team of [null, undefined]) expect(refusal(() => readPayload({ appId: CONFIG.appId }, press({ team, user: { id: "U0000000001" } }))), "nothing does not equal nothing").toBe(403);
  });

  it.each<[what: string, payload: unknown]>([
    ...[null, 1, "text", [], {}, [1]].map((payload): [string, unknown] => [JSON.stringify(payload), payload]), ["no person", press({ user: null })], ["a person without an ID", press({ user: {} })], ["an ID that no database holds", press({ user: { id: "U\0" } })], ["an ID that is a number", press({ user: { id: 1 } })],
    ...[undefined, null, {}, [], [null], [{}]].map((actions): [string, unknown] => [`actions ${JSON.stringify(actions)}`, press({ actions })]), ["no message", press({ container: undefined })], ["a message without a conversation", press({ container: { message_ts: "1" } })],
    ...[undefined, null, 7, "", "apr_01", `${KEY}.2`, `v2.${KEY}.2`, `v1.${KEY}`, `v1.${KEY}.0`, `v1.${KEY}.-1`, `v1.${KEY}.1e3`, `v1.${KEY}.9999999999`, "v1.not-a-key.2", `v1.${KEY}.2 `].map((value): [string, unknown] => [`the value ${JSON.stringify(value)}`, press(act({ value }))]),
    ["no time", press(act({ action_ts: undefined }))],
  ])("is refused as unreadable, and never breaks: %s", (_what, payload) => { expect(refusal(() => readPayload(CONFIG, payload))).toBe(400); });

  it("is one field of a form", () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    expect(readPayload(CONFIG, readBody(bytes(new URLSearchParams({ payload: JSON.stringify(press()) }).toString())))).toEqual(CLICK);
    for (const body of ["", "payload=", "payload=%7B", "other=1", "{}", "%E0%A4%A"]) expect(refusal(() => readBody(bytes(body))), body).toBe(400);
  });
});
