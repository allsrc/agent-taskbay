import { randomUUID } from "node:crypto";
import type { EntityManager, MikroORM } from "@mikro-orm/core";
import type { NewDelivery } from "../../application/ports/channels";
import type { AccountRecord, ChannelKind, ChannelRecord } from "../../domain/channel-model";
import { DatabaseChannelRepository } from "./channel-repository";

/** The repository in a transaction of its own per call, as the services use it, and rows to start from. */
export function channelStore(orm: MikroORM, organizationId: string) {
  const run = <T>(work: (channels: DatabaseChannelRepository, em: EntityManager) => Promise<T>) =>
    orm.em.fork({ clear: true, useContext: false }).transactional((em) => work(new DatabaseChannelRepository(em), em));
  const sql = <Row = Record<string, unknown>>(text: string, args: unknown[] = []) => orm.em.fork().getConnection().execute(text, args) as unknown as Promise<Row[]>;
  /** A channel that works, unless `over` says otherwise. */
  const newChannel = (kind: ChannelKind, over: Partial<ChannelRecord> = {}): ChannelRecord => { const now = new Date(); return { id: randomUUID(), organizationId, kind, state: "on", config: {}, secret: null, problem: null,
    heardAt: now, checkedAt: null, checkAt: null, failures: 0, listeningSince: null, listenerUntil: null, stateSince: now, createdAt: now, updatedAt: now, version: 0, ...over }; };
  const channel = async (kind: ChannelKind, over: Partial<ChannelRecord> = {}) => (await run((channels) => channels.save(newChannel(kind, over))))!;
  const newAccount = (channelId: string, membershipId: string, over: Partial<AccountRecord> = {}): AccountRecord => { const now = new Date(); return { id: randomUUID(), organizationId, channelId, membershipId, state: "pending", externalId: null,
    label: null, address: null, notify: "needs_me", problem: null, pending: null, codeSentAt: null, codeAttempts: 0, createdAt: now, updatedAt: now, ...over }; };
  /** Somebody's link, made the way the services make it. */
  const linked = async (channelId: string, membershipId: string, externalId: string, over: Partial<AccountRecord> = {}) => {
    const account = newAccount(channelId, membershipId, over);
    await run(async (channels) => { await channels.saveAccount(account); await channels.link(account.id, { externalId, address: { conversation: `D-${externalId}` }, label: externalId }, new Date()); });
    return account.id;
  };
  const card = (to: { channelId: string; accountId: string }, requestId: string, over: Partial<NewDelivery> = {}): NewDelivery => { const now = new Date();
    return { organizationId, ...to, kind: "card", notificationId: null, requestId, revision: 1, availableAt: now, giveUpAt: new Date(now.getTime() + 3_600_000), ...over }; };
  return { run, sql, newChannel, channel, newAccount, linked, card };
}
