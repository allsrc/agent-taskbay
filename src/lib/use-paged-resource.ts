"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchJson } from "./conditional-fetch";
import { queuedRead } from "./queued-read";
import { subscribeTaskFreshness } from "./task-freshness";

interface Paged<P> { url: string; pages: P[]; loading: boolean; loadingMore: boolean; error?: string }
const start = <P>(url: string): Paged<P> => ({ url, pages: [], loading: true, loadingMore: false });
const FAILED = "Could not load server state.";
/** The session ended. */
class SignedOut extends Error {}

/**
 * A list that grows by "load more" and stays live. `url` answers `{ …, next }`, and `next` goes back as `cursor`. A new `url`
 * starts over. After a live change, on focus and on `refresh()` every page that is open is read again from the first one: a new
 * row moves the page borders, so older pages kept as they were would leave rows out. Unchanged pages answer 304. After an
 * error the pages stay, and `refresh` or `loadMore` tries again.
 */
export function usePagedResource<P extends { next: string | null }>(url: string) {
  const [state, setState] = useState<Paged<P>>(() => start(url));
  const actions = useRef<{ refresh(): void; loadMore(): void }>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    /** How many pages the person has open; the pages last shown are fewer while one is loading. */
    let wanted = 1;
    let shown: P[] = [];
    const update = (next: Partial<Paged<P>>) => {
      if (!signal.aborted) setState((previous) => ({ ...(previous.url === url ? previous : start<P>(url)), ...next }));
    };
    async function page(cursor: string | null): Promise<P> {
      const address = cursor === null ? url : `${url}${url.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
      const { ok, body, status } = await fetchJson<P & { error?: { message?: string } }>(address, signal);
      if (!ok) throw new (status === 401 ? SignedOut : Error)(body.error?.message ?? FAILED);
      return body;
    }
    const load = queuedRead(async () => {
      try {
        const pages = [await page(null)];
        for (let last = pages[0]; last.next !== null && pages.length < wanted; last = pages[pages.length - 1]) pages.push(await page(last.next));
        // An unchanged page is the same object again, so an unchanged list does not render.
        const same = pages.length === shown.length && pages.every((item, index) => item === shown[index]);
        if (!same) shown = pages;
        setState((previous) => signal.aborted || (same && previous.url === url && !previous.loading && !previous.loadingMore && !previous.error)
          ? previous : { url, pages: shown, loading: false, loadingMore: false });
        wanted = pages.length;
      } catch (error) {
        wanted = Math.max(1, shown.length);
        update({ loading: false, loadingMore: false, error: error instanceof SignedOut && shown.length ? undefined : error instanceof Error ? error.message : FAILED });
      }
    }, signal);
    const reload = () => { void load(); };
    actions.current = {
      refresh: reload,
      loadMore() {
        if (wanted > shown.length || !shown.at(-1)?.next) return;
        wanted = shown.length + 1;
        update({ loadingMore: true });
        reload();
      },
    };
    reload();
    const unsubscribe = subscribeTaskFreshness(reload);
    window.addEventListener("focus", reload);
    return () => { controller.abort(); unsubscribe(); window.removeEventListener("focus", reload); };
  }, [url]);

  const refresh = useCallback(() => actions.current?.refresh(), []);
  const loadMore = useCallback(() => actions.current?.loadMore(), []);
  const { pages, loading, loadingMore, error } = state.url === url ? state : start<P>(url);
  return { pages, hasMore: Boolean(pages.at(-1)?.next), loadMore, loading, loadingMore, error, refresh };
}
