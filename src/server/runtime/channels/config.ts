import { keyRing } from "../../adapters/db/secret-box";
import { isLoopback } from "../../adapters/outbound-http/url-safety";
import { kindAllowed, receivesBy, type ChannelRecord, type ChannelsAllowed, type PersonalChannelKind } from "../../domain/channel-model";
import { developmentSignIn } from "../approval-policy";

type Environment = Readonly<Record<string, string | undefined>>;

/** An address without a path, or undefined. */
function originOf(value: string | undefined): URL | undefined {
  const url = value && URL.canParse(value) ? new URL(value) : undefined;
  return url && ["http:", "https:"].includes(url.protocol) && url.href === `${url.origin}/` ? url : undefined;
}
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/**
 * The kinds of channel that `A2A_CHANNELS` opens, for example `slack,webhook,email:smtp.example.com`. Unset means none. Runs when the web
 * process and the worker start, and throws one sentence about the first thing that is wrong. Then the worker ends, and Next.js answers 500.
 */
export function channelsAllowed(environment: Environment = process.env): ChannelsAllowed {
  const testOrigin = testOriginOf(environment);
  const allowed = { webhook: false, slack: false, teams: false, emailHosts: [] as string[], testOrigin };
  const entries = (environment.A2A_CHANNELS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  for (const entry of entries) {
    // Teams joins this list with its adapter.
    if (entry === "slack" || entry === "webhook") allowed[entry] = true;
    else if (entry.startsWith("email:") && HOST.test(entry.slice("email:".length))) allowed.emailHosts.push(entry.slice("email:".length));
    else throw new Error(`A2A_CHANNELS cannot contain "${entry}". It takes slack, webhook and email:<mail server>, separated by commas, for example slack,email:smtp.example.com.`);
  }
  if (!entries.length) return allowed;
  const console = originOf(environment.A2A_AUTH_ORIGIN);
  if (!console) throw new Error("A2A_CHANNELS needs A2A_AUTH_ORIGIN, the address of this console without a path, because messages link to it.");
  // A worker that was not told how people sign in would let them approve their own work from a chat, without ever signing in.
  if (developmentSignIn(environment) && !isLoopback(console.hostname)) throw new Error("A2A_CHANNELS needs real sign-in unless A2A_AUTH_ORIGIN is an address of this computer only: set A2A_AUTH_MODE=oidc (or NODE_ENV=production without A2A_AUTH_MODE), the same for the web process and every worker.");
  try { keyRing(environment); } catch { throw new Error("A2A_CHANNELS needs A2A_VAULT_KEYS and A2A_VAULT_ACTIVE_KEY, because the secrets of a channel are sealed with them."); }
  return allowed;
}

const PERSONAL: readonly PersonalChannelKind[] = ["slack", "teams", "email"];
/** The kinds that reach people and that the operator opened. Without any, no process reads or writes anything about channels. */
export const personalKinds = (allowed: ChannelsAllowed): PersonalChannelKind[] => PERSONAL.filter((kind) => kindAllowed(allowed, kind));

/** For tests only: one address on this computer that stands in for every platform. */
function testOriginOf(environment: Environment): string | null {
  if (!environment.A2A_CHANNEL_TEST_ORIGIN) return null;
  const [platform, console] = [originOf(environment.A2A_CHANNEL_TEST_ORIGIN), originOf(environment.A2A_AUTH_ORIGIN)];
  if (!platform || !console || !isLoopback(platform.hostname) || !isLoopback(console.hostname))
    throw new Error("A2A_CHANNEL_TEST_ORIGIN is for tests on one computer: it and A2A_AUTH_ORIGIN must be loopback addresses, such as http://127.0.0.1:4000.");
  return platform.origin;
}

/** The address of this console for people, as in the links of a message. Only while channels are allowed. */
export const consoleOrigin = (environment: Environment = process.env): string => originOf(environment.A2A_AUTH_ORIGIN)?.origin ?? "";
/** The address a platform can reach, unless an administrator enters another one. */
export const publicOrigin = (environment: Environment = process.env): string => originOf(environment.A2A_PUSH_CALLBACK_ORIGIN)?.origin ?? consoleOrigin(environment);
/** The complete address that Slack or Azure calls. Null while the channel has no ID, and for one that nobody calls. */
export function receivesAt({ id, kind, config }: Pick<ChannelRecord, "kind" | "config"> & { id: string | null }, environment: Environment = process.env): string | null {
  const origin = typeof config.publicOrigin === "string" ? config.publicOrigin : publicOrigin(environment);
  return id && origin && (kind === "slack" || kind === "teams") && receivesBy(config) === "address" ? `${origin}/api/webhooks/channels/${id}` : null;
}
