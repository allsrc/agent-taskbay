// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePagedResource } from "./use-paged-resource";

vi.mock("./task-freshness", () => ({ subscribeTaskFreshness: () => () => undefined }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Page = { items: number[]; next: string | null };
let container: HTMLDivElement, root: Root;
let list: ReturnType<typeof usePagedResource<Page>>;
/** The server's rows, newest first; a cursor is the last row already sent. */
let rows: number[];
let failure: number | null;
let requests: string[];
let hold: Promise<void> | undefined;

function List({ url }: { url: string }) {
  const value = usePagedResource<Page>(url);
  useEffect(() => { list = value; });
  return null;
}
const show = (url: string) => act(async () => root.render(<List url={url} />));
const items = () => list.pages.flatMap((page) => page.items);

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  rows = [6, 5, 4, 3, 2, 1]; failure = null; requests = []; hold = undefined;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push(url); await hold;
    if (failure) return Response.json({ error: { message: "The database is down." } }, { status: failure });
    const cursor = new URL(url, "http://x").searchParams.get("cursor");
    const rest = cursor ? rows.filter((row) => row < Number(cursor)) : rows;
    const page: Page = { items: rest.slice(0, 2), next: rest.length > 2 ? String(rest[1]) : null };
    const etag = `"${JSON.stringify(page)}"`;
    if ((init?.headers as Record<string, string> | undefined)?.["If-None-Match"] === etag) return new Response(null, { status: 304 });
    return Response.json(page, { headers: { ETag: etag } });
  }));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe("usePagedResource", () => {
  it("adds pages until there are none, keeping the query of the address", async () => {
    await show("/api/list?limit=2");
    expect(list).toMatchObject({ loading: false, loadingMore: false, hasMore: true }); expect(items()).toEqual([6, 5]);
    await act(async () => list.loadMore());
    await act(async () => list.loadMore());
    expect(items()).toEqual([6, 5, 4, 3, 2, 1]); expect(list.hasMore).toBe(false);
    expect(requests).toContain("/api/list?limit=2&cursor=5");
    const before = requests.length;
    await act(async () => list.loadMore());
    expect(requests).toHaveLength(before);
    await show("/api/plain"); await act(async () => list.loadMore());
    expect(requests.at(-1)).toBe("/api/plain?cursor=5");
  });

  it("keeps the rows without an error when the session ends, because the shell says so", async () => {
    await show("/api/ended");
    failure = 401; await act(async () => list.refresh());
    expect(items()).toEqual([6, 5]); expect(list.error).toBeUndefined();
    failure = 503; await act(async () => list.refresh());
    expect(list.error).toBe("The database is down.");
  });

  it("leaves no row out when new rows push others onto the next page", async () => {
    await show("/api/moving"); await act(async () => list.loadMore());
    expect(items()).toEqual([6, 5, 4, 3]);
    rows = [7, ...rows];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(items()).toEqual([7, 6, 5, 4]);
  });

  it("keeps the same pages when nothing changed", async () => {
    await show("/api/still"); await act(async () => list.loadMore());
    const { pages } = list; const before = requests.length;
    await act(async () => list.refresh());
    expect(requests).toHaveLength(before + 2);
    expect(list.pages).toBe(pages);
  });

  it("keeps the pages after a failure and tries again on request", async () => {
    await show("/api/failing"); failure = 503;
    await act(async () => list.loadMore());
    expect(list).toMatchObject({ error: "The database is down.", loadingMore: false, hasMore: true }); expect(items()).toEqual([6, 5]);
    failure = null;
    await act(async () => list.loadMore());
    expect(list.error).toBeUndefined(); expect(items()).toEqual([6, 5, 4, 3]);
  });

  it("asks once for a double click, and starts over for another address", async () => {
    await show("/api/double");
    let release = () => {}; hold = new Promise((resolve) => { release = resolve; });
    await act(async () => { list.loadMore(); list.loadMore(); });
    expect(list.loadingMore).toBe(true);
    await act(async () => { release(); hold = undefined; await Promise.resolve(); });
    expect(items()).toEqual([6, 5, 4, 3]);
    hold = new Promise(() => undefined);
    await show("/api/other");
    expect(list).toMatchObject({ pages: [], loading: true, hasMore: false });
  });
});
