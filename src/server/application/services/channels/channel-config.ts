import { z } from "zod";
import { FOUND_NAMES, kindAllowed, receivesBy, type ChannelKind, type ChannelRecord, type ChannelsAllowed, type Json } from "../../../domain/channel-model";
import { ChannelError } from "./channel-error";

const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Enter an ID such as 00000000-0000-0000-0000-000000000000.").toLowerCase();
/** The part after the @, or a mail server. */
const domain = z.string().max(253).regex(/^(?=.*[a-z])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/, "Enter a domain such as example.com, in lower case.");
const token = (start: string) => z.string().max(1000).regex(new RegExp(`^${start}[\\x21-\\x7e]+$`), `This starts with ${start} and has no spaces.`);
/** A field that may stay empty: a form sends it as "". */
const optional = <T>(schema: z.ZodType<T>) => z.preprocess((value) => value === "" || value === null ? undefined : value, schema.optional()).optional();
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const publicOrigin = optional(z.string().max(300).refine((value) => { const url = URL.canParse(value) ? new URL(value) : undefined;
  return url?.origin === value && (url.protocol === "https:" || LOOPBACK.includes(url.hostname)); }, "Enter an address such as https://taskbay.example.com, without a path."));
// Also runs for a text that is no address at all. That has its own message.
const webhookUrl = z.url({ protocol: /^https?$/ }).max(2000).refine((value) => { if (!URL.canParse(value)) return true; const { username, password, search, hash } = new URL(value); return !(username || password || search || hash); },
  "Enter an address without a user name, a password, a query string or a fragment. The key is a field of its own.");
const oneLine = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Use one line.");

interface Setup {
  /** What an administrator may set. A key that is named neither here nor in `FOUND_NAMES` is refused. */
  config(allowed: ChannelsAllowed): z.ZodType<Json>;
  /** Every secret is optional, because an empty field keeps the stored one. */
  secret: z.ZodType<Json>;
  /** The secrets without which the channel stays `off`. */
  needs(config: Json): readonly string[];
  /** When one of these changes, every secret has to be typed again: a stored one must not be sent to another place. */
  secretAgain: readonly string[];
  /** When one of these changes, the way in has to prove itself again. Also when any secret changes. */
  heardAgain: readonly string[];
}

const SETUP: Readonly<Record<ChannelKind, Setup>> = {
  webhook: {
    // The operator's allowlist is checked where the environment can be read.
    config: () => z.object({ url: webhookUrl }).strict(),
    secret: z.object({ key: z.string().min(32, "Use at least 32 characters.").max(1000).optional() }).strict() as z.ZodType<Json>,
    needs: () => ["key"], secretAgain: ["url"], heardAgain: [],
  },
  slack: {
    config: () => z.object({ publicOrigin, receive: optional(z.enum(["address", "connection"])).transform((receive) => receive ?? "address") }).strict() as unknown as z.ZodType<Json>,
    secret: z.object({ botToken: token("xoxb-").optional(), signingSecret: z.string().min(20, "The signing secret is longer.").max(200).regex(/^[\x21-\x7e]+$/, "The signing secret has no spaces.").optional(),
      appToken: token("xapp-").optional() }).strict() as z.ZodType<Json>,
    needs: (config) => ["botToken", receivesBy(config) === "connection" ? "appToken" : "signingSecret"],
    secretAgain: [], heardAgain: ["publicOrigin", "receive"],
  },
  teams: {
    config: () => z.object({ publicOrigin, tenantId: guid, appId: guid }).strict() as unknown as z.ZodType<Json>,
    secret: z.object({ clientSecret: z.string().min(8).max(1000).regex(/^[\x21-\x7e]+$/, "The client secret has no spaces.").optional() }).strict() as z.ZodType<Json>,
    needs: () => ["clientSecret"], secretAgain: ["tenantId", "appId"], heardAgain: ["publicOrigin", "appId"],
  },
  email: {
    config: ({ emailHosts }) => z.object({ host: z.string().refine((host) => emailHosts.includes(host), "This mail server is not allowed on this installation."), port: z.union([z.literal(465), z.literal(587)]),
      user: optional(z.string().max(320)).transform((user) => user ?? null), from: z.email().max(320), fromName: oneLine, domains: z.array(domain).min(1, "Name at least one domain.").max(50) }).strict(),
    secret: z.object({ password: z.string().min(1).max(1000).optional() }).strict() as z.ZodType<Json>,
    needs: ({ user }) => user ? ["password"] : [], secretAgain: ["host", "port", "user"], heardAgain: [],
  },
};

export const channelSetup = (kind: ChannelKind): Pick<Setup, "secretAgain" | "heardAgain"> => SETUP[kind];

function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  // Names the field and our own words, never what was sent: it may be a secret in the wrong field, or in the place of a name.
  if (!parsed.success) throw new ChannelError(parsed.error.issues.map(({ code, path, message }) => `${path.join(".") || "settings"}: ${code === "unrecognized_keys" ? "There is a name that is not known here." : message}`).join("; "), 400);
  return parsed.data;
}
/**
 * What an administrator sent, checked. A form may send back the settings it was given: what the check found is left out, and so is an optional
 * field or a secret that is empty.
 */
export function parseChannelInput(kind: ChannelKind, input: { config: unknown; secret?: unknown }, allowed: ChannelsAllowed): { config: Json; secret: Json } {
  const typed = typeof input.secret === "object" && input.secret !== null ? Object.fromEntries(Object.entries(input.secret).filter(([, value]) => value !== "" && value !== undefined && value !== null)) : {};
  const sent = typeof input.config === "object" && input.config !== null ? Object.fromEntries(Object.entries(input.config).filter(([name]) => !FOUND_NAMES[kind].includes(name))) : input.config;
  const config = read(SETUP[kind].config(allowed), sent);
  return { config: Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)), secret: read(SETUP[kind].secret, typed) };
}
/**
 * Whether the operator and this release still allow a stored channel. `A2A_CHANNELS` may name another mail server by now, and a release may
 * refuse what an earlier one accepted. Names that the schema does not know are no reason: the check found them, or another release wrote them.
 * A channel that was forgotten has no settings, so it is allowed like its kind.
 */
export function channelAllowed(allowed: ChannelsAllowed, { kind, config }: Pick<ChannelRecord, "kind" | "config">): boolean {
  if (!kindAllowed(allowed, kind)) return false;
  const { error } = SETUP[kind].config(allowed).safeParse(config);
  return !Object.keys(config).length || !error?.issues.some(({ code }) => code !== "unrecognized_keys");
}
/** The secrets that are still missing. A channel stays `off` until there are none: an empty value to compare with would switch the proof off. */
export const missingSecrets = (kind: ChannelKind, config: Json, secret: Json): string[] => SETUP[kind].needs(config).filter((name) => typeof secret[name] !== "string" || !secret[name]);
