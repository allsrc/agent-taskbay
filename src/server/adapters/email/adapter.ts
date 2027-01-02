import { createHash } from "node:crypto";
import { z } from "zod";
import type { ChannelAdapter, Failed, Notice, OpenChannel } from "../../application/ports/channels";
import type { ChannelsAllowed } from "../../domain/channel-model";
import { compose } from "./mail";
import { configOf, domainOf, errorNumbers, failureOf, login, send, smtpOptions } from "./smtp";

/** ASCII only, and no longer than every mail server takes. */
const ADDRESS = z.email().max(254).refine((address) => address.lastIndexOf("@") <= 64);
const WRONG_DOMAIN: Failed = { kind: "unreachable", code: "wrong_domain" };
const mayReceive = (channel: OpenChannel, address: string) => configOf(channel).domains.includes(domainOf(address));
/** One notice has its own ID. Several have one of their own, so that only the same mail again looks like the same mail, also when a repeat brings them in another order. */
const idOf = (notices: readonly Notice[]) => notices.length === 1 ? notices[0]!.id : createHash("sha256").update(notices.map(({ id }) => id).sort().join("\n")).digest("hex").slice(0, 32);

/**
 * Mail over SMTP, for notices only. It says that there is something to do and links to it. Nothing can be decided from a mail, and "sent" means
 * that the mail server accepted it: what happens after that nobody tells us.
 */
export function emailAdapter({ testOrigin }: Pick<ChannelsAllowed, "testOrigin">): ChannelAdapter {
  const call = async <T>(signal: AbortSignal, work: () => Promise<T>): Promise<T | Failed> => {
    try { return await work(); } catch (error) {
      // The code says less than the server did.
      if (!signal.aborted) console.warn(`[agent-taskbay] the mail server did not take a call: ${errorNumbers(error)}`);
      return failureOf(error);
    }
  };
  return {
    // 25 mails a minute stay under every limit that Microsoft and Google name.
    kind: "email", noticesPerMessage: 20, pace: { postMs: 2400, updateMs: 2400 },
    async check(channel, signal) { const options = smtpOptions(channel, testOrigin); return call(signal, async () => { await login(options, signal); return { kind: "ok" as const, config: {} }; }); },
    async locate(channel, who) {
      const typed = who.trim(), address = typed.toLowerCase();
      if (!ADDRESS.safeParse(typed).success || !mayReceive(channel, address)) return WRONG_DOMAIN;
      return { kind: "located", externalId: address, address: { conversation: address }, label: address };
    },
    async notify(channel, { conversation: to }, notices, signal) {
      // An administrator may have taken the domain out since somebody linked the address.
      if (!mayReceive(channel, to)) return WRONG_DOMAIN;
      const { from, fromName } = configOf(channel), options = smtpOptions(channel, testOrigin), mail = { id: idOf(notices), from: { name: fromName, address: from }, to, ...compose(notices, { origin: channel.origin, to }) };
      return call(signal, async () => { await send(options, mail, signal); return { kind: "sent" as const, message: null }; });
    },
  };
}
