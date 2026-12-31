import { isIP } from "node:net";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { ExplainedError } from "../../domain/explained-error";

export function privateNetworksAllowed(): boolean {
  return process.env.A2A_ALLOW_PRIVATE_NETWORKS === "true" ||
    (process.env.NODE_ENV !== "production" && process.env.A2A_ALLOW_PRIVATE_NETWORKS !== "false");
}
export function addressAllowed(address: string, allowPrivate = privateNetworksAllowed()): boolean {
  try {
    const parsed = ipaddr.process(address);
    const range = parsed.range();
    return range === "unicast" || (allowPrivate && ["private", "uniqueLocal", "loopback"].includes(range));
  } catch { return false; }
}
/** An address that only this computer can reach. */
export const isLoopback = (hostname: string) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

/** `origins`: a fixed list of ours that replaces the operator's list of agents, for calls to a platform. Never anything a person typed. */
export function validateTargetUrl(input: string, origins?: readonly string[]): URL {
  let url: URL;
  try { url = new URL(input); } catch { throw new ExplainedError("Enter a valid absolute agent URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new ExplainedError("Agent URLs must use HTTP(S) without credentials, query strings or fragments.");
  if (origins) {
    // Plain HTTP only to the stand-in that a test runs on this computer.
    if (!origins.includes(url.origin) || (url.protocol !== "https:" && !isLoopback(url.hostname))) throw new ExplainedError("This address does not belong to the platform.");
    return url;
  }
  const production = process.env.NODE_ENV === "production";
  const demo = process.env.A2A_AUTH_MODE === "development" && process.env.A2A_ALLOW_DEVELOPMENT_AUTH === "true";
  const allowlist = (process.env.A2A_ALLOWED_AGENT_ORIGINS ?? "").split(",").filter(Boolean).map((value) => {
    const configured = new URL(value.trim());
    if (configured.href !== `${configured.origin}/`) throw new ExplainedError("Agent allowlist entries must be exact origins.");
    return configured.origin;
  });
  // Explicit demo mode (development identity on a production build, as the local launcher runs) may reach any origin until an
  // allowlist is configured. A configured allowlist is always enforced, and every other production profile requires one.
  if ((allowlist.length || (production && !demo)) && !allowlist.includes(url.origin)) throw new ExplainedError("Agent target is not in the configured origin allowlist (A2A_ALLOWED_AGENT_ORIGINS).");
  if (production && !demo && url.protocol !== "https:") throw new ExplainedError("Production agent targets require HTTPS.");
  return url;
}
export async function resolveTarget(input: string, resolver = lookup, origins?: readonly string[]) {
  const url = validateTargetUrl(input, origins);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }]
    : await resolver(hostname, { all: true, verbatim: true }).catch(() => { throw new ExplainedError(`No address was found for ${hostname}.`); });
  if (!addresses.length || addresses.some(({address}) => !addressAllowed(address))) throw new ExplainedError("Agent network address is blocked.");
  return { url, addresses };
}
export async function assertSafeUrl(input: string): Promise<URL> { return (await resolveTarget(input)).url; }
export async function assertSafeInterfaceUrl(input: string, protocolBinding?: string): Promise<void> {
  // The SDK gRPC factory does not expose a connection-bound resolver. Do not let it bypass this policy.
  if (protocolBinding?.toUpperCase() === "GRPC") throw new ExplainedError("gRPC transport is unavailable under the hardened network policy; advertise an HTTP binding.");
  await assertSafeUrl(input);
}
export async function assertSafeAgentCard(card: Record<string, unknown>): Promise<void> {
  const urls: string[] = [];
  if (typeof card.url === "string") urls.push(card.url);
  if (Array.isArray(card.supportedInterfaces)) for (const entry of card.supportedInterfaces) {
    if (entry && typeof entry === "object" && typeof entry.url === "string" && entry.protocolBinding?.toUpperCase() !== "GRPC") urls.push(entry.url);
  }
  await Promise.all(urls.map(assertSafeUrl));
}
