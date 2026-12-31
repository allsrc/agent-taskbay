"use client";

import { useEffect, useReducer, useState } from "react";
import { subscribeTaskFreshness } from "./task-freshness";
import { fetchJson } from "./conditional-fetch";
import { queuedRead } from "./queued-read";

/** Read after live invalidations and on focus; task-freshness polls only while the live stream is down. */
export function useServerResource<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string; loading: boolean }>({ url, loading: true });
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const load = queuedRead(async () => {
      try {
        const { ok, body, unchanged, signedOut } = await fetchJson<T & { error?: { message?: string } }>(url, controller.signal);
        if (!ok) {
          const error = body.error?.message ?? "Could not load server state.";
          if (!signedOut) throw new Error(error);
          if (!controller.signal.aborted) setState((previous) => (previous.url === url && previous.data !== undefined ? previous : { url, error, loading: false }));
          return;
        }
        // A 304 leaves a settled, error-free state as is, so nothing re-renders.
        if (!controller.signal.aborted) setState((previous) => unchanged && previous.url === url && !previous.error && !previous.loading ? previous
          : { url, data: body as T, loading: false });
      } catch (error) {
        if (!controller.signal.aborted) setState((previous) => ({
          url, data: previous.url === url ? previous.data : undefined,
          error: error instanceof Error ? error.message : "Could not load server state.", loading: false,
        }));
      }
    }, controller.signal);
    void load();
    const onFocus = () => { void load(); };
    const unsubscribe = subscribeTaskFreshness(onFocus);
    window.addEventListener("focus", onFocus);
    return () => { controller.abort(); unsubscribe(); window.removeEventListener("focus", onFocus); };
  }, [url, revision]);
  return {
    data: state.url === url ? state.data : undefined,
    error: state.url === url ? state.error : undefined,
    loading: state.url === url ? state.loading : true,
    refresh,
  };
}
