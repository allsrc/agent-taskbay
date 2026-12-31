import { CommandFailureError, failureFromResponse } from "./command-failure";

/** Dispatched on `window` when a request finds that the person is no longer signed in. */
export const SESSION_ENDED = "agent-taskbay:session-ended";

const UNREACHABLE = "The server could not be reached. Check your connection.";
/** `fetch`, but what a browser says when there is no answer ("Failed to fetch") is said in words that are the same everywhere. */
export async function reach(url: string, init?: RequestInit): Promise<Response> {
  try { return await fetch(url, init); } catch (error) {
    if (error instanceof TypeError) throw new CommandFailureError(UNREACHABLE);
    throw error;
  }
}

export interface ApiRequest {
  /** Defaults to POST with a `json` body and GET without. */
  method?: string;
  json?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

/**
 * The one way screens call Taskbay's own JSON routes. Rejects with a `CommandFailureError` that carries the server's message,
 * kind and details. An answer without a body resolves to undefined.
 */
export async function apiFetch<T>(url: string, { method, json, idempotencyKey, signal }: ApiRequest = {}): Promise<T> {
  const response = await reach(url, {
    method: method ?? (json === undefined ? "GET" : "POST"), cache: "no-store", signal,
    headers: { ...(json === undefined ? {} : { "Content-Type": "application/json" }), ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event(SESSION_ENDED));
    const { message, ...extra } = await failureFromResponse(response);
    throw new CommandFailureError(message, extra);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
