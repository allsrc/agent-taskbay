"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, type ApiRequest } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import type { MyNotificationSettingsView } from "@/shared/channel-types";

const SOON_MS = 2_000;
/** So long after a change the page looks for what becomes of it, such as an address that the mail server does not take. */
const WATCH_MS = 30_000;

export type ChangeMine = (path: string, request: ApiRequest) => Promise<void>;

/** One's own channels as the server has them: read again on return to the tab, and every two seconds while a worker looks for an account or sends something. */
export function useMyChannels() {
  const [view, setView] = useState<MyNotificationSettingsView>();
  const [error, setError] = useState("");
  const [watching, setWatching] = useState(false);
  // A read that began before a change was done would put the state of before back on the screen.
  const changes = useRef(0), watch = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(async () => {
    const started = changes.current;
    const { next, failure } = await apiFetch<MyNotificationSettingsView>("/api/notifications/settings").then((value) => ({ next: value, failure: "" }), (cause: unknown) => ({ next: undefined, failure: failureFromError(cause, "Could not load your notification settings.").message }));
    if (started !== changes.current) return;
    if (next) setView(next);
    setError(failure);
  }, []);
  const nothing = view?.anyAllowed === false, busy = watching || (view?.channels.some(({ state }) => state === "finding" || state === "code_sent") ?? false);
  useEffect(() => {
    const visible = () => { if (!document.hidden) void load(); };
    if (nothing) return;
    visible();
    const timer = busy ? setInterval(visible, SOON_MS) : undefined;
    window.addEventListener("focus", visible);
    return () => { clearInterval(timer); window.removeEventListener("focus", visible); };
  }, [load, busy, nothing]);
  useEffect(() => () => clearTimeout(watch.current), []);

  /** One change, and the state after it. Rejects with the reason when nothing was changed. */
  const change = useCallback<ChangeMine>(async (path, request) => {
    try {
      const next = await apiFetch<MyNotificationSettingsView>(`/api/notifications/${path}`, request);
      changes.current++; setView(next); setError(""); setWatching(true);
      clearTimeout(watch.current); watch.current = setTimeout(() => setWatching(false), WATCH_MS);
    } catch (cause) { void load(); throw cause; } // What was refused may have ended something, such as a code that is too old.
  }, [load]);
  return { view, error, load, change };
}
