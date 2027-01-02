import { createSafeFetch, NotConnectedError } from "../outbound-http/safe-fetch";
import type { Failed, OpenChannel } from "../../application/ports/channels";

/** The methods of Slack that Taskbay uses. */
export type Method = "auth.test" | "bots.info" | "users.lookupByEmail" | "users.info" | "conversations.open" | "chat.postMessage" | "chat.update";
/** `scopes`: what the app may do, as Slack says with every answer. Null when it did not say. */
export interface Answer { kind: "ok"; data: Readonly<Record<string, unknown>>; scopes: readonly string[] | null }
export type Call = (channel: OpenChannel, method: Method, args: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<Answer | Failed>;

const TIMEOUT_MS = 10_000;
/** Slack counts by the minute. Only for an answer that does not say how long to wait. */
const WAIT_MS = 30_000;
const NO_ANSWER: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: true };
export const LOGIN_REFUSED: Failed = { kind: "broken", code: "login_refused", checkShows: true };

const WAIT: ReadonlySet<unknown> = new Set(["ratelimited", "rate_limited"]);
/**
 * What the names of Slack's errors mean for us. What Slack says about the app, the workspace or the network stops the channel, and its messages
 * wait. Every other name, also one that Slack invents tomorrow, is a refusal of this one message: trying again would be refused again, and the
 * log has the name. `access_denied` is one of those, because Slack explains it with the resource that the call named, and one person must not
 * stop the channel for everybody. `check` names no person, so there it is about the app.
 */
const MEANS: ReadonlyArray<readonly [Failed, readonly string[]]> = [
  [NO_ANSWER, ["service_unavailable", "request_timeout", "internal_error", "fatal_error", "team_added_to_org", "org_login_required", "update_failed", "external_channel_migrating"]],
  [LOGIN_REFUSED, ["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type", "team_access_not_granted", "accesslimited", "two_factor_setup_required", "enterprise_is_restricted"]],
  [{ kind: "broken", code: "permission_missing", checkShows: true }, ["missing_scope"]],
  // About the app or the workspace, and not about the person. A check writes no message, so it may not notice.
  [{ kind: "broken", code: "permission_missing", checkShows: false }, ["messages_tab_disabled", "no_permission"]],
  [{ kind: "broken", code: "posting_forbidden", checkShows: false }, ["restricted_action", "ekm_access_denied", "message_limit_exceeded"]],
  // There may be another conversation with the same person by now, for example after the app was installed again.
  [{ kind: "moved" }, ["channel_not_found"]],
  [{ kind: "unreachable", code: "nobody_found" }, ["users_not_found", "user_not_found"]],
  [{ kind: "unreachable", code: "not_a_member" }, ["user_not_visible", "invalid_user_combination"]],
  [{ kind: "unreachable", code: "person_gone" }, ["user_disabled", "is_archived", "app_access_restricted"]],
  [{ kind: "refused", code: "message_gone" }, ["message_not_found", "cant_update_message", "edit_window_closed", "is_inactive"]],
  [{ kind: "refused", code: "too_large" }, ["msg_too_long", "msg_blocks_too_long"]],
];
const FAILED: ReadonlyMap<string | undefined, Failed> = new Map(MEANS.flatMap(([failed, names]) => names.map((name) => [name, failed] as const)));

function parsed(body: string): Record<string, unknown> | undefined {
  try { const value: unknown = JSON.parse(body); return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined; } catch { return undefined; }
}

/** Calls Slack at `origin`. One call is one request: whoever calls decides whether to try again. Nothing is kept between two calls. */
export const slackClient = (origin: string): Call => async (channel, method, args, signal) => {
  const { botToken } = channel.secret;
  if (typeof botToken !== "string" || !botToken) return LOGIN_REFUSED;
  const fetcher = createSafeFetch({ auth: { type: "bearer", token: botToken }, headers: {}, telemetry: [], timeoutMs: TIMEOUT_MS, maxResponseBytes: 1_000_000, origins: [origin], keepHeaders: ["retry-after", "x-oauth-scopes"] });
  // Every method takes a form, and some take nothing else. A list is JSON inside it, as Slack's own client sends it.
  const body = new URLSearchParams(Object.entries(args).map(([name, value]) => [name, typeof value === "string" ? value : JSON.stringify(value)])).toString();
  let response: Response, answer: Record<string, unknown> | undefined;
  try {
    response = await fetcher(`${origin}/api/${method}`, { method: "POST", signal, body, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    answer = parsed(await response.text());
  } catch (error) { return error instanceof NotConnectedError ? { kind: "retry", code: "not_connected", mayHaveArrived: false } : NO_ANSWER; }
  if (response.ok && answer?.ok === true) {
    const scopes = response.headers.get("x-oauth-scopes");
    return { kind: "ok", data: answer, scopes: scopes?.split(",").map((scope) => scope.trim()).filter(Boolean) ?? null };
  }
  // The name of an error is one word. Whatever else stands there is a sentence, and may repeat what the call was about.
  const name = typeof answer?.error === "string" && /^[a-z0-9_]{1,60}$/.test(answer.error) ? answer.error : undefined;
  console.warn(`[agent-taskbay] Slack refused ${method}: ${response.status} ${name ?? "(no name)"}`);
  if (response.status === 429 || WAIT.has(name)) { const seconds = response.headers.get("retry-after") ?? ""; return { kind: "later", afterMs: /^[1-9]\d{0,5}$/.test(seconds) ? Number(seconds) * 1000 : WAIT_MS }; }
  // No JSON: something between Slack and us answered.
  if (response.status >= 500 || answer?.ok !== false) return NO_ANSWER;
  return FAILED.get(name) ?? { kind: "refused", code: "message_refused" };
};
