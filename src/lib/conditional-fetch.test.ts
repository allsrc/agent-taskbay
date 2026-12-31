import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_ENDED } from "./api-fetch";
import { fetchJson } from "./conditional-fetch";

afterEach(() => vi.unstubAllGlobals());

describe("live reads", () => {
  it("say that the session ended on 401, and survive an error page that is not JSON", async () => {
    const target = new EventTarget(); const ended = vi.fn(); target.addEventListener(SESSION_ENDED, ended);
    vi.stubGlobal("window", target);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("<h1>Bad gateway</h1>", { status: 502 }))
      .mockResolvedValueOnce(Response.json({ error: { message: "Sign in." } }, { status: 401 })));
    expect(await fetchJson("/api/inbox")).toEqual({ ok: false, body: {}, unchanged: false, signedOut: false });
    expect(ended).not.toHaveBeenCalled();
    expect(await fetchJson("/api/inbox")).toMatchObject({ ok: false, signedOut: true });
    expect(ended).toHaveBeenCalledTimes(1);
  });
});
