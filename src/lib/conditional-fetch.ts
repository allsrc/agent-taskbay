import { SESSION_ENDED } from "./api-fetch";

const MAX_ENTRIES = 50;
const held = new Map<string, { etag: string; body: unknown }>();

/**
 * GET JSON with `If-None-Match` from a tab-local memory cache. Responses are `no-store`, so the browser
 * keeps nothing; a `304` reuses the body held here. `unchanged` lets callers skip re-rendering. `signedOut`: the shell already
 * says that the session ended, so a screen that has something to show keeps it instead of adding an error of its own.
 */
export async function fetchJson<T>(url: string, signal?: AbortSignal) {
  const previous = held.get(url);
  const response = await fetch(url, { cache: "no-store", signal,
    ...(previous ? { headers: { "If-None-Match": previous.etag } } : {}) });
  if (response.status === 304 && previous) return { ok: true as const, body: previous.body as T, unchanged: true, signedOut: false };
  // Live reads are usually the first to find out, since they run without a click.
  if (response.status === 401) window.dispatchEvent(new Event(SESSION_ENDED));
  // A proxy in between can answer an error with a page instead of JSON; the caller then shows its own message.
  const body = await (response.ok ? response.json() : response.json().catch(() => ({})));
  const etag = response.headers.get("etag");
  if (response.ok && etag) {
    held.delete(url);
    held.set(url, { etag, body });
    if (held.size > MAX_ENTRIES) held.delete(held.keys().next().value as string);
  } else held.delete(url);
  return { ok: response.ok, body: body as T, unchanged: false, signedOut: response.status === 401 };
}
