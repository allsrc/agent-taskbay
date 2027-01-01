import { NextResponse } from "next/server";
import { isExplained } from "../domain/explained-error";

const UNEXPECTED = "Something went wrong on the server. Try again.";

const statusOf = (error: unknown) => (error && typeof error === "object" && "status" in error && typeof error.status === "number" ? error.status : undefined);

/**
 * What an unexpected error is, for the log. One with a code is named by it, because the message of a database or network error can quote stored
 * text or connection details, and so can a JSON error. The error object itself is never logged: a database error carries its query and values.
 */
export function describeError(error: unknown): string {
  const causes: string[] = [];
  for (let cause = error; cause instanceof Error && causes.length < 3; cause = cause.cause) {
    const code = "code" in cause && (typeof cause.code === "string" || typeof cause.code === "number") ? `/${cause.code}` : "";
    causes.push(`${cause.name}${code}${code || cause instanceof SyntaxError ? "" : `: ${cause.message.slice(0, 500)}`}`);
  }
  const frames = error instanceof Error ? (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 8) : [];
  return [causes.join(", caused by ") || typeof error, ...frames].join("\n");
}

/** The text of a failure for the person who asked. An error that has none written for them becomes a fixed text, and the log says what it was. */
export function failureText(error: unknown): string {
  if (error instanceof Error && (isExplained(error) || statusOf(error) !== undefined)) {
    if (error.cause !== undefined) console.error(`[agent-taskbay] ${error.message} ${describeError(error.cause)}`);
    return error.message;
  }
  console.error(`[agent-taskbay] request failed: ${describeError(error)}`);
  return UNEXPECTED;
}

/** How long to wait, for the header of a `429`. A limit says when its budget is there again, as some last an hour. Without a word from the error a minute. */
export function retryAfter(error: unknown): { "Retry-After": string } {
  const wait = error && typeof error === "object" && "retryAfterMs" in error && typeof error.retryAfterMs === "number" ? error.retryAfterMs : 60_000;
  return { "Retry-After": String(Math.max(1, Math.ceil(wait / 1000))) };
}

/** `status` is for an `ExplainedError`, which has none of its own. An unexpected error is always a 500. */
export function apiError(error: unknown, status = 502) {
  const known = statusOf(error) ?? (isExplained(error) ? status : undefined);
  const message = failureText(error);
  const name = known !== undefined && error instanceof Error ? error.name : "Error";
  const kind = known !== undefined && error && typeof error === "object" && "kind" in error && typeof error.kind === "string" ? error.kind : undefined;
  const details = known !== undefined && error && typeof error === "object" && "details" in error && error.details && typeof error.details === "object" ? error.details : undefined;
  return NextResponse.json({ error: { name, message, ...(kind ? { kind } : {}), ...(details ? { details } : {}) } }, {
    status: known ?? 500,
    headers: { "Cache-Control": "no-store", ...(known === 429 ? retryAfter(error) : {}) },
  });
}
