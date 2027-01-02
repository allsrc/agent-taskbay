"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch, type ApiRequest } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import type { ChannelsPageView } from "@/shared/channel-types";

const SETTLED_MS = 10_000, CHANGING_MS = 3_000;

/** The channels as the server has them now: read again while the page is open, and more often while a worker is checking one or turning it off. */
export function useChannels() {
  const [page, setPage] = useState<ChannelsPageView>();
  const [error, setError] = useState("");
  // A read that began before a change was done would put the state of before back on the screen.
  const changes = useRef(0);

  const load = useCallback(async () => {
    const started = changes.current;
    const { next, failure } = await apiFetch<ChannelsPageView>("/api/channels").then((value) => ({ next: value, failure: "" }), (cause: unknown) => ({ next: undefined, failure: failureFromError(cause, "Could not load the channels.").message }));
    if (started !== changes.current) return;
    if (next) setPage(next);
    setError(failure);
  }, []);
  const changing = page?.channels.some(({ state }) => state === "checking" || state === "closing") ?? false;
  useEffect(() => {
    const visible = () => { if (!document.hidden) void load(); };
    visible();
    const timer = setInterval(visible, changing ? CHANGING_MS : SETTLED_MS);
    window.addEventListener("focus", visible);
    return () => { clearInterval(timer); window.removeEventListener("focus", visible); };
  }, [load, changing]);

  /** One change. Resolves to the state after it, and rejects with the reason when nothing was changed. */
  const change = useCallback(async (path: string, request: ApiRequest) => {
    try { const next = await apiFetch<ChannelsPageView>(`/api/channels/${path}`, request); changes.current++; setPage(next); return next; }
    // The reason is often that somebody else changed the same channel first.
    catch (cause) { void load(); throw cause; }
  }, [load]);
  return { page, error, load, change };
}
