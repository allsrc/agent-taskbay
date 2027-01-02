import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { cut, storable } from "../../../shared/storable";
import { InboundRefused, type Inbound, type SignedRequest } from "../../application/ports/channels";
import type { Json } from "../../domain/channel-model";
import { MAX_REASON, REASON } from "./card";

const MAX_AGE_SECONDS = 300;

/** Whether Slack signed exactly these bytes with this secret, not longer than five minutes ago. */
export function signed(request: SignedRequest, secret: unknown, now: Date): boolean {
  const time = request.header("x-slack-request-timestamp") ?? "", given = request.header("x-slack-signature") ?? "";
  // Anybody can sign with an empty secret.
  if (typeof secret !== "string" || !secret || !/^\d{1,12}$/.test(time) || !/^v0=[0-9a-f]{64}$/.test(given)) return false;
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(time)) > MAX_AGE_SECONDS) return false;
  const expected = `v0=${createHmac("sha256", secret).update(`v0:${time}:`).update(request.body).digest("hex")}`;
  return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/** A name that Slack made, such as an ID or a time stamp. It is compared and stored, and never read. */
const name = z.string().regex(/^[\x21-\x7e]{1,200}$/);
// Every other field is left out. Slack adds new ones at any time.
const PAYLOAD = z.object({ type: z.string(), api_app_id: name, team: z.object({ id: name }).nullish(), user: z.object({ id: name, team_id: name.nullish() }) });
const ACTIONS = z.object({ actions: z.array(z.object({ action_id: z.string() })).min(1) });
const PRESS = z.object({ container: z.object({ channel_id: name, message_ts: name }), actions: z.array(z.object({ action_ts: name, value: z.string() })).min(1) });
const VALUE = /^v1\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([1-9]\d{0,8})$/;
/** What somebody typed beside the buttons. Slack names it after its block, whose name changes with every update. */
const STATE = z.object({ state: z.object({ values: z.record(z.string(), z.record(z.string(), z.object({ value: z.unknown().optional() }))) }) });

const read = <T>(schema: z.ZodType<T>, payload: unknown): T => { const { data, success } = schema.safeParse(payload); if (!success) throw new InboundRefused(400); return data; };
function reasonOf(payload: unknown): string {
  // Nobody has seen Slack send this for a message yet. Without it, or in another shape, the decision counts and says "No reason given".
  const typed = Object.values(STATE.safeParse(payload).data?.state.values ?? {}).map((block) => block[REASON]?.value).find((value) => typeof value === "string");
  return typeof typed === "string" ? cut(storable(typed), MAX_REASON).trim() : "";
}

/**
 * Reads what Slack sent, after it was proven that Slack sent it: by the signature of a request, or by the connection it came over. `config` names
 * the app and the workspace that it has to be for.
 */
export function readPayload({ appId, teamId }: Json, payload: unknown): Inbound {
  const { type, api_app_id, team, user } = read(PAYLOAD, payload);
  // No workspace: the app was installed for a whole organization, and nobody can tell for which workspace this is.
  if (!appId || !teamId || api_app_id !== appId || team?.id !== teamId || (user.team_id && user.team_id !== teamId)) throw new InboundRefused(403);
  if (type !== "block_actions") return { kind: "ignored" };
  const action = read(ACTIONS, payload).actions[0]!.action_id;
  if (action !== "approve" && action !== "reject") return { kind: "ignored" };
  const { container: { channel_id: conversation, message_ts: message }, actions: [pressed] } = read(PRESS, payload), [, clickKey, revision] = VALUE.exec(pressed!.value) ?? [];
  // Only a conversation between one person and the app starts with D. Everywhere else others read along, and could press.
  if (!conversation.startsWith("D")) throw new InboundRefused(403);
  if (!clickKey) throw new InboundRefused(400);
  return { kind: "click", delivery: [user.id, conversation, message, action, pressed!.action_ts].join(" "), externalId: user.id, clickKey, revision: Number(revision), approve: action === "approve", reason: reasonOf(payload), message: { conversation, message } };
}

/** A press is a form with one field of JSON. */
export function readBody(body: Uint8Array): unknown {
  try { return JSON.parse(new URLSearchParams(new TextDecoder().decode(body)).get("payload") ?? ""); } catch { throw new InboundRefused(400); }
}
