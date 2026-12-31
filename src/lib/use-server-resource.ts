"use client";

import { useEffect, useReducer, useState } from "react";
import { subscribeTaskFreshness } from "./task-freshness";
import { fetchJson } from "./conditional-fetch";
import { queuedRead } from "./queued-read";

/** Read after live invalidations and on focus; task-freshness polls only while the live stream is down. */
export function useServerResource<T>(url: string | null) {
  const [state, setState] = useState<{ url: string | null; data?: T; error?: string; status?: number; loading: boolean }>({ url, loading: true });
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const load = queuedRead(async () => {
      let answered: number | undefined;
      try {
        const { ok, body, unchanged, status } = await fetchJson<T & { error?: { message?: string } }>(url, controller.signal);
        answered = status;
        if (!ok) throw new Error(body.error?.message ?? "Could not load server state.");
        // A 304 leaves a settled, error-free state as is, so nothing re-renders.
        if (!controller.signal.aborted) setState((previous) => unchanged && previous.url === url && !previous.error && !previous.loading ? previous
          : { url, data: body as T, loading: false });
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Could not load server state.";
        // The shell says that the session ended; what is on screen stays as it is.
        setState((previous) => (answered === 401 && previous.url === url && previous.data !== undefined ? previous
          : { url, data: previous.url === url ? previous.data : undefined, error: message, status: answered, loading: false }));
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
    /** The HTTP status behind `error`: 404 when there is no such thing for this person, undefined when the server did not answer. */
    status: state.url === url ? state.status : undefined,
    loading: state.url === url ? state.loading : true,
    refresh,
  };
}
