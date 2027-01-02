import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SignedRequest } from "@/server/application/ports/channels";
import { RateLimitError } from "@/server/application/ports/rate-limit";

const received = vi.hoisted((): { answer(id: string, request: unknown): Promise<unknown> } => ({ answer: async () => ({ status: 200, body: null }) }));
vi.mock("@/server/runtime/channels/inbox", () => ({ receiveChannelRequest: (id: string, request: unknown) => received.answer(id, request) }));
import * as route from "./route";

const call = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  route.POST(new Request("http://localhost/api/webhooks/channels/c1", { method: "POST", body, headers, duplex: "half" } as RequestInit), { params: Promise.resolve({ channelId: "c1" }) });
const shown = async (answer: Response) => [answer.status, await answer.text(), answer.headers.get("Cache-Control")];
let log: string[];
beforeEach(() => { log = []; vi.spyOn(console, "error").mockImplementation((line: string) => { log.push(line); }); });
afterEach(() => { vi.restoreAllMocks(); });

it("hands over the bytes as they came, and passes on the answer for the platform", async () => {
  const bytes = new Uint8Array([0, 255, 13, 10, 32, 128]), seen: Array<[string, SignedRequest]> = [];
  received.answer = async (id, request) => { seen.push([id, request as SignedRequest]); return { status: 202, body: { type: "message" } }; };
  const answer = await call(bytes, { "X-Signature": "v0=1" });
  expect(await shown(answer)).toEqual([202, "{\"type\":\"message\"}", "no-store"]);
  const [[id, request]] = seen as [[string, SignedRequest]];
  expect([id, [...request.body], request.header("x-signature"), request.header("x-other")]).toEqual(["c1", [...bytes], "v0=1", null]);
  received.answer = async (_id, request) => ({ status: (request as SignedRequest).body.length ? 500 : 401, body: null });
  expect(await shown(await call(null)), "nothing at all is not proven").toEqual([401, "", "no-store"]);
  expect(Object.keys(route).sort()).toEqual(["POST", "runtime"]);
});

it("reads no more than a megabyte, and no body that breaks off", async () => {
  const answer = vi.fn(async () => ({ status: 200, body: null }));
  received.answer = answer;
  const part = new Uint8Array(300_000);
  let sent = 0;
  const endless = new ReadableStream({ pull(controller) { sent++; controller.enqueue(part); } });
  expect(await shown(await call(endless))).toEqual([400, "", "no-store"]);
  expect(sent, "the rest is not waited for").toBeLessThan(8);
  expect(await shown(await call(new Uint8Array(1024 * 1024 + 1)))).toEqual([400, "", "no-store"]);
  expect((await call("x", { "Content-Length": "2000000" })).status).toBe(400);
  expect(await shown(await call(new ReadableStream({ pull(controller) { controller.error(new Error("gone")); } })))).toEqual([400, "", "no-store"]);
  expect([answer.mock.calls.length, log]).toEqual([0, []]);
  expect((await call(new Uint8Array(1024 * 1024))).status).toBe(200);
});

it("says how long to wait, and that a press was not saved, without a reason and without filling the log", async () => {
  received.answer = async () => { throw new RateLimitError(12_300); };
  const limited = await call("x");
  expect([await shown(limited), limited.headers.get("Retry-After")]).toEqual([[429, "", "no-store"], "13"]);
  received.answer = async () => { throw Object.assign(new Error("private-host refused private-user"), { name: "DriverException", code: "ECONNREFUSED" }); };
  for (let times = 0; times < 20; times++) expect(await shown(await call("x"))).toEqual([503, "", "no-store"]);
  expect(log).toEqual([expect.stringMatching(/^\[agent-taskbay\] a request to a channel could not be saved: DriverException\/ECONNREFUSED/)]);
  expect(log[0]).not.toContain("private");
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
  await call("x");
  expect(log.length, "a longer outage is not silent").toBe(2);
});
