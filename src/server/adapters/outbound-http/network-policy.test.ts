import { createServer } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
const resolver = vi.hoisted(() => vi.fn());
vi.mock("node:dns/promises", () => ({lookup: resolver}));
import { createSafeFetch, MAX_AGENT_RESPONSE_BYTES, NotConnectedError } from "./safe-fetch";
afterEach(() => {vi.unstubAllEnvs();resolver.mockReset();});
it("rejects DNS rebinding at the socket even after a public preflight; no request or auth reaches the private target", async () => {
  let requests = 0;
  const server = createServer((_req,res) => {requests++;res.end("private");});
  await new Promise<void>((resolve) => server.listen(0,"127.0.0.1",resolve));
  try {
    vi.stubEnv("NODE_ENV", "test");vi.stubEnv("A2A_ALLOWED_AGENT_ORIGINS", "");vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "false");
    resolver.mockResolvedValueOnce([{address: "8.8.8.8", family: 4}]).mockResolvedValue([{address: "127.0.0.1", family: 4}]);
    const port = (server.address() as {port: number}).port;
    const safeFetch = createSafeFetch({auth: {type: "bearer", token: "private-token"}, headers: {}, telemetry: [], timeoutMs: 2000});
    await expect(safeFetch(`http://rebind.test:${port}/card`)).rejects.toThrow();
    expect(resolver).toHaveBeenCalledTimes(2);expect(requests).toBe(0);
  } finally {server.closeAllConnections();await new Promise<void>((resolve) => server.close(() => resolve()));}
});
it("enforces actual streamed size without a Content-Length header", async () => {
  const server = createServer((_req,res) => {
    res.writeHead(200, {"Content-Type": "application/octet-stream"});
    const block = Buffer.alloc(1024 * 1024);
    for (let offset = 0; offset <= MAX_AGENT_RESPONSE_BYTES; offset += block.length) res.write(block);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0,"127.0.0.1",resolve));
  try {
    vi.stubEnv("NODE_ENV", "test");vi.stubEnv("A2A_ALLOWED_AGENT_ORIGINS", "");vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "true");
    const port = (server.address() as {port: number}).port;
    const response = await createSafeFetch({auth: {type: "none"}, headers: {}, telemetry: [], timeoutMs: 5000})(`http://127.0.0.1:${port}/data`);
    await expect(response.arrayBuffer()).rejects.toThrow("safety limit");
  } finally {server.closeAllConnections();await new Promise<void>((resolve) => server.close(() => resolve()));}
});

const listen = async (handler: Parameters<typeof createServer>[1]) => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as { port: number }).port}`, close: () => { server.closeAllConnections(); return new Promise<void>((resolve) => server.close(() => resolve())); } };
};
const platformFetch = (origins: string[], more: Partial<Parameters<typeof createSafeFetch>[0]> = {}) => createSafeFetch({ auth: { type: "none" }, headers: {}, telemetry: [], timeoutMs: 1000, origins, ...more });

it("reaches a platform by a fixed list, whatever the operator allows for agents, and only over HTTPS", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("A2A_ALLOWED_AGENT_ORIGINS", "https://agents.example.com"); vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "true");
  const fetcher = platformFetch(["https://slack.com", "http://slack.example.com"]);
  for (const address of ["https://agents.example.com/x", "http://slack.com/api", "http://slack.example.com/api", "https://slack.com.evil.test/"]) await expect(fetcher(address), address).rejects.toThrow("does not belong to the platform");
  expect(resolver).not.toHaveBeenCalled();
  resolver.mockResolvedValue([{ address: "10.0.0.1", family: 4 }]); vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "false");
  await expect(fetcher("https://slack.com/api"), "the address check stays").rejects.toThrow("Agent network address is blocked.");
});
it("keeps the response headers it was asked for, from a stand-in on this computer", async () => {
  vi.stubEnv("NODE_ENV", "production"); vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "true");
  const server = await listen((_request, response) => { response.writeHead(429, { "Retry-After": "7", "X-Other": "1" }); response.end("{}"); });
  try {
    const kept = await platformFetch([server.origin], { keepHeaders: ["retry-after"] })(`${server.origin}/api`), usual = await platformFetch([server.origin])(`${server.origin}/api`);
    expect([kept.headers.get("retry-after"), kept.headers.get("x-other"), usual.headers.get("retry-after")]).toEqual(["7", null, null]);
    await Promise.all([kept.text(), usual.text()]);
  } finally { await server.close(); }
});
it("tells a request that was never sent from one that may have arrived", async () => {
  vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("A2A_ALLOW_PRIVATE_NETWORKS", "true");
  const gone = await listen(() => undefined); await gone.close();
  await expect(platformFetch([gone.origin])(gone.origin)).rejects.toBeInstanceOf(NotConnectedError);
  resolver.mockRejectedValue(new Error("not found"));
  await expect(platformFetch(["https://slack.com"])("https://slack.com/api")).rejects.toBeInstanceOf(NotConnectedError);
  let requests = 0;
  const silent = await listen(() => { requests++; }), broken = await listen((request) => { requests++; request.socket.destroy(); });
  try {
    for (const { origin } of [silent, broken]) { const error = await platformFetch([origin])(origin, { method: "POST", body: "x" }).catch((caught: unknown) => caught); expect(error).toBeInstanceOf(Error); expect(error).not.toBeInstanceOf(NotConnectedError); }
    expect(requests).toBe(2);
  } finally { await silent.close(); await broken.close(); }
});
