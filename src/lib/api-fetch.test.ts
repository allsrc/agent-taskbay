import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, SESSION_ENDED } from "./api-fetch";
import { CommandFailureError } from "./command-failure";

afterEach(() => vi.unstubAllGlobals());
function answer(response: Response) {
  const request = vi.fn().mockResolvedValue(response); const target = new EventTarget(); const ended = vi.fn();
  target.addEventListener(SESSION_ENDED, ended);
  vi.stubGlobal("fetch", request); vi.stubGlobal("window", target);
  return { request, ended };
}

describe("apiFetch", () => {
  it("reads JSON without caching it", async () => {
    const { request } = answer(Response.json({ n: 1 }));
    expect(await apiFetch("/api/a")).toEqual({ n: 1 });
    expect(request).toHaveBeenCalledWith("/api/a", expect.objectContaining({ method: "GET", cache: "no-store", headers: {} }));
    expect(request.mock.calls[0][1]).not.toHaveProperty("body");
  });
  it("sends a body, a key and a signal", async () => {
    const { request } = answer(new Response(null, { status: 204 })); const { signal } = new AbortController();
    expect(await apiFetch("/api/a", { json: { a: 1 }, idempotencyKey: "k", signal })).toBeUndefined();
    expect(request).toHaveBeenCalledWith("/api/a", { method: "POST", cache: "no-store", signal, body: '{"a":1}', headers: { "Content-Type": "application/json", "Idempotency-Key": "k" } });
    answer(Response.json({})); await apiFetch("/api/a", { method: "DELETE" });
    expect(vi.mocked(fetch)).toHaveBeenCalledWith("/api/a", expect.objectContaining({ method: "DELETE" }));
  });
  it("rejects with the server's message, kind and details", async () => {
    const { ended } = answer(Response.json({ error: { message: "Refused.", kind: "approval_open", details: { hidden: 1 } } }, { status: 409 }));
    const failure = await apiFetch("/api/a").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandFailureError);
    expect(failure).toMatchObject({ message: "Refused.", kind: "approval_open", status: 409, details: { hidden: 1 } });
    expect(ended).not.toHaveBeenCalled();
  });
  it("says once that the session ended on 401", async () => {
    const { ended } = answer(new Response("not json", { status: 401 }));
    await expect(apiFetch("/api/a")).rejects.toMatchObject({ status: 401, message: "The request failed." });
    expect(ended).toHaveBeenCalledTimes(1);
  });
});
