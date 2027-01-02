import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { ChannelAdapter, ChannelCounts, ChannelNote, ChannelRepository, Destination, NewDelivery, NotSentRow, Settlement, ToldRow } from "../../application/ports/channels";
import type { ClickRefusal } from "../../domain/card-view";
import { MAX_CARDS_PER_HOUR, type AccountRecord, type Address, type ChannelKind, type ChannelRecord, type ChannelState, type DeliveryRecord, type Json, type MessageRef, type NotifyChoice, type PersonalChannelKind, type ProblemCode, type QuietHours, type Sealed } from "../../domain/channel-model";
import { cut, storable } from "../../../shared/storable";
import { ChannelAccountEntity, ChannelDeliveryEntity, ChannelEntity, MembershipEntity } from "./entities";

const channelRecord = (row: ChannelEntity): ChannelRecord => ({ id: row.id, organizationId: row.organizationId, kind: row.kind, state: row.state, config: row.configJson,
  secret: row.secretCiphertext && row.secretKeyId ? { ciphertext: row.secretCiphertext, keyId: row.secretKeyId } : null, problem: row.problem ?? null, heardAt: row.heardAt ?? null,
  checkedAt: row.checkedAt ?? null, checkAt: row.checkAt ?? null, failures: row.failures ?? 0, listeningSince: row.listeningSince ?? null, listenerUntil: row.listenerUntil ?? null,
  stateSince: row.stateSince, createdAt: row.createdAt, updatedAt: row.updatedAt, version: row.version ?? 1 });
const accountRecord = (row: ChannelAccountEntity): AccountRecord => ({ id: row.id, organizationId: row.organizationId, channelId: row.channelId, membershipId: row.membershipId, state: row.state,
  externalId: row.externalId ?? null, label: row.label ?? null, address: row.addressJson ?? null, notify: row.notify, problem: row.problem ?? null, pending: row.pendingJson ?? null,
  codeSentAt: row.codeSentAt ?? null, codeAttempts: row.codeAttempts ?? 0, createdAt: row.createdAt, updatedAt: row.updatedAt });
const deliveryRecord = (row: ChannelDeliveryEntity): DeliveryRecord => ({ id: row.id, organizationId: row.organizationId, channelId: row.channelId, accountId: row.accountId, kind: row.kind,
  notificationId: row.notificationId ?? null, requestId: row.requestId ?? null, revision: row.revision ?? null, clickKey: row.clickKey, status: row.status, priority: row.priority, wanted: row.wanted ?? 1,
  shown: row.shown ?? null, messages: row.messagesJson, reply: row.reply ?? null, availableAt: row.availableAt, giveUpAt: row.giveUpAt, attempts: row.attempts ?? 0,
  errorCode: row.errorCode ?? null, sentAt: row.sentAt ?? null, createdAt: row.createdAt, updatedAt: row.updatedAt });

const marks = (values: readonly unknown[]) => values.map(() => "?").join(", ");
const after = (time: Date, ms: number) => new Date(time.getTime() + ms);
const date = (value: string | Date | null) => value === null ? null : new Date(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An update is tried for this long after the last change, and a closed card is still compared for this long. */
const UPDATE_FOR_MS = 7 * 86_400_000;
const MINUTE = 60_000;
/** Nothing of this message is on the platform yet. */
const UNSENT = "messages_json = '[]'::jsonb";
/** The approval of this message may still be decided. */
const OPEN = "request_id in (select id from decision_requests where status in ('pending', 'changes_requested'))";
/** Everything a link held about the outside account. */
const ENDED = "state = 'ended', external_id = null, label = null, address_json = null, problem = null, pending_json = null, updated_at = ?";
/** When the present state began: before now if it stays the same. The first argument is the state, the second is now. */
const STATE_SINCE = "state_since = case when state = ? then state_since else ?::timestamptz end";
/** Turned off: nothing new goes out. */
const TURNED_OFF: ReadonlySet<ChannelState> = new Set(["closing", "off"]);
/** Adds the copy that the first argument names, unless it is known. The second argument is the same copy. */
const WITH_COPY = "case when messages_json @> ?::jsonb then messages_json else messages_json || ?::jsonb end";

/** The channels of the organization that something belongs to. */
const OF_CHANNEL = "organization_id = (select organization_id from channels where id = ?)";
const OF_DELIVERY = "organization_id = (select organization_id from channel_deliveries where id = ?)";
const ofAccounts = (ids: readonly string[]) => `organization_id in (select organization_id from channel_accounts where id in (${marks(ids)}))`;

/**
 * Settings, links and messages of the channels (docs/reference/data-model.md). Whatever changes a link or a message locks the channels of
 * the organization first, by ID, and that one lock protects everything below them. Locking links and messages in an order would not do:
 * others may add a row between two statements, and then two transactions wait for each other. What goes over every organization passes over
 * the rows that somebody else holds instead, and so never waits while it holds something itself.
 */
export class DatabaseChannelRepository implements ChannelRepository {
  constructor(private readonly em: EntityManager) {}

  private query<Row = { id: string }>(sql: string, args: readonly unknown[] = []) {
    return this.em.getConnection().execute(sql, args as unknown[], "all", this.em.getTransactionContext()) as unknown as Promise<Row[]>;
  }

  /** All of them, because a request may have cards on each. New rows that refer to a channel do not wait for it. */
  private lockChannels(which: string, args: readonly unknown[] = []) {
    return this.query<{ id: string; state: ChannelState }>(`select id, state from channels where ${which} order by id for no key update`, args);
  }

  // ---- settings

  async list(organizationId: string) { return (await this.em.find(ChannelEntity, { organizationId }, { refresh: true, orderBy: { kind: "asc" } })).map(channelRecord); }
  async all() { return (await this.em.find(ChannelEntity, {}, { refresh: true, orderBy: { id: "asc" } })).map(channelRecord); }
  async find(organizationId: string, kind: ChannelKind) { const row = await this.em.findOne(ChannelEntity, { organizationId, kind }, { refresh: true }); return row ? channelRecord(row) : undefined; }
  async findById(id: string) { const row = await this.em.findOne(ChannelEntity, { id }, { refresh: true }); return row ? channelRecord(row) : undefined; }

  async lockChannel(organizationId: string, kind: ChannelKind) {
    await this.lockChannels("organization_id = ?", [organizationId]);
    return this.find(organizationId, kind);
  }

  async counts(organizationId: string, now: Date) {
    const rows = await this.query<{ id: string } & ChannelCounts>(`select c.id, (select count(*)::int from channel_accounts a where a.channel_id = c.id and a.state = 'linked') as linked,
        (select count(*)::int from channel_deliveries d where d.channel_id = c.id and ((d.status = 'sending' and d.lease_until > ?) or (d.status in ('pending', 'sending')
          and (c.state not in ('closing', 'off') or (c.state = 'closing' and d.messages_json <> '[]'::jsonb))))) as waiting,
        (select count(*)::int from channel_deliveries d where d.channel_id = c.id and d.status = 'failed' and d.${UNSENT}) as "notSent",
        (select count(*)::int from decision_requests r join channel_deliveries d on d.request_id = r.id where r.organization_id = c.organization_id and r.status = 'pending'
          and d.channel_id = c.id and d.messages_json <> '[]'::jsonb) as "openCards"
      from channels c where c.organization_id = ?`, [now, organizationId]);
    return new Map(rows.map(({ id, ...counts }) => [id, counts]));
  }

  async save(channel: ChannelRecord) {
    // Nobody would ever end that: a webhook has no cards to correct, and no worker checks it.
    if (channel.kind === "webhook" && channel.state === "closing") throw new Error("A webhook has no cards, so it is saved as off and never as closing.");
    await this.lockChannels("organization_id = ?", [channel.organizationId]);
    const values = [channel.state, JSON.stringify(channel.config), channel.secret?.ciphertext ?? null, channel.secret?.keyId ?? null, channel.problem, channel.heardAt, channel.checkedAt, channel.checkAt, channel.failures, channel.updatedAt];
    const [saved] = channel.version === 0
      ? await this.query(`insert into channels (state, config_json, secret_ciphertext, secret_key_id, problem, heard_at, checked_at, check_at, failures, updated_at, state_since, id, organization_id, kind, created_at, version)
          values (?, ?::jsonb, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) on conflict (organization_id, kind) do nothing returning id`, [...values, channel.updatedAt, channel.id, channel.organizationId, channel.kind, channel.createdAt])
      : await this.query(`update channels set state = ?, config_json = ?::jsonb, secret_ciphertext = ?, secret_key_id = ?, problem = ?, heard_at = ?, checked_at = ?, check_at = ?, failures = ?, updated_at = ?,
          ${STATE_SINCE}, version = version + 1 where id = ? and organization_id = ? and version = ? returning id`, [...values, channel.state, channel.updatedAt, channel.id, channel.organizationId, channel.version]);
    return saved && this.findById(saved.id);
  }

  async reseal(id: string, from: Sealed, to: Sealed) {
    await this.lockChannels(OF_CHANNEL, [id]);
    return (await this.query("update channels set secret_ciphertext = ?, secret_key_id = ? where id = ? and secret_ciphertext = ? and secret_key_id = ? returning id", [to.ciphertext, to.keyId, id, from.ciphertext, from.keyId])).length > 0;
  }

  async setState(channel: Pick<ChannelRecord, "id" | "version">, from: readonly ChannelState[], to: Exclude<ChannelState, "off">,
    changes: { problem?: ProblemCode | null; failures?: number; checkAt?: Date | null; checkedAt?: Date; found?: Json }, now: Date) {
    await this.lockChannels(OF_CHANNEL, [channel.id]);
    return this.note(channel.id, { version: channel.version, state: { from, to } }, changes, now);
  }

  /** Writes what a worker learned, if the settings and the state are still the ones it worked with. The version stays. */
  private async note(id: string, { version, state }: Pick<ChannelNote, "version" | "state">, changes: { problem?: ProblemCode | null; failures?: number; checkAt?: Date | null; checkedAt?: Date; found?: Json }, now: Date) {
    const sets: string[] = [], args: unknown[] = [];
    const set = (column: string, value: unknown, mark = "?") => { if (value !== undefined) { sets.push(`${column} = ${mark}`); args.push(value); } };
    set("state", state?.to); set("problem", changes.problem); set("failures", changes.failures); set("check_at", changes.checkAt); set("checked_at", changes.checkedAt);
    set("config_json", changes.found && JSON.stringify(storable(changes.found)), "config_json || ?::jsonb");
    if (state) { sets.push(STATE_SINCE); args.push(state.to, now); }
    if (!sets.length) return false;
    return (await this.query(`update channels set ${sets.join(", ")} where id = ? and version = ?${state ? ` and state in (${marks(state.from)})` : ""} returning id`,
      [...args, id, version, ...state?.from ?? []])).length > 0;
  }

  async heard({ id, version }: Pick<ChannelRecord, "id" | "version">, now: Date) {
    // The first request gives the cards their buttons, so writing it may wait. Every later one only tells how long ago the last was: if somebody holds the channel, that is left to the next.
    await this.query(`update channels set heard_at = ? where id = ? and version = ? and (heard_at is null
      or (heard_at < ? and exists (select 1 from channels where id = ? for no key update skip locked)))`, [now, id, version, after(now, -MINUTE), id]);
  }

  async claimCheck(kinds: readonly PersonalChannelKind[], now: Date, leaseUntil: Date) {
    if (!kinds.length) return undefined;
    const [due] = await this.query(`update channels set check_at = ? where id = (select id from channels where kind in (${marks(kinds)}) and state <> 'off' and check_at <= ?
      order by check_at, id limit 1 for no key update skip locked) returning id`, [leaseUntil, ...kinds, now]);
    return due && this.findById(due.id);
  }

  async withdraw(id: string, now: Date) {
    await this.lockChannels(OF_CHANNEL, [id]);
    await this.query(`update channel_deliveries set status = 'skipped', error_code = null, updated_at = ? where channel_id = ? and status = 'pending' and ${UNSENT}`, [now, id]);
    return this.touch("channel_id = ? and request_id in (select id from decision_requests where status = 'pending')", [id], now);
  }

  async endClosing({ id, version }: Pick<ChannelRecord, "id" | "version">, now: Date) {
    await this.lockChannels(OF_CHANNEL, [id]);
    if (!(await this.query("update channels set state = 'off', state_since = ?, check_at = null where id = ? and version = ? and state = 'closing' returning id", [now, id, version])).length) return false;
    await this.query(`update channel_deliveries set status = 'skipped', error_code = null, lease_owner = null, lease_until = null, updated_at = ?
      where channel_id = ? and ${UNSENT} and (status = 'pending' or (status = 'sending' and lease_until <= ?))`, [now, id, now]);
    return true;
  }

  async forget(id: string, now: Date) {
    if ((await this.lockChannels(OF_CHANNEL, [id])).find((channel) => channel.id === id)?.state !== "off") return undefined;
    const ended = await this.query(`update channel_accounts set ${ENDED} where channel_id = ? and state <> 'ended' returning id`, [now, id]);
    // What was sent stays on record. IDs of messages mean nothing in another workspace.
    await this.query(`update channel_deliveries set status = case when not ${UNSENT} then 'sent' when status in ('pending', 'sending') then 'skipped' else status end, messages_json = '[]'::jsonb, wanted = 0,
      lease_owner = null, lease_until = null, updated_at = ? where channel_id = ?`, [now, id]);
    await this.query(`update channels set config_json = '{}'::jsonb, secret_ciphertext = null, secret_key_id = null, problem = null, heard_at = null, checked_at = null, check_at = null, failures = 0, post_after = null,
      update_after = null, early_after = null, listener_owner = null, listener_until = null, listening_since = null, updated_at = ?, version = version + 1 where id = ?`, [now, id]);
    return ended.length;
  }

  // ---- the one worker that holds an outbound connection

  async claimListener(kind: PersonalChannelKind, owner: string, now: Date, leaseUntil: Date) {
    const [free] = await this.query(`update channels set listener_owner = ?, listener_until = ?, listening_since = null where id = (select id from channels where kind = ? and state in ('on', 'waiting')
      and config_json->>'receive' = 'connection' and (listener_until is null or listener_until <= ?) order by id limit 1 for no key update skip locked) returning id`, [owner, leaseUntil, kind, now]);
    return free && this.findById(free.id);
  }
  async holdListener({ id, version }: Pick<ChannelRecord, "id" | "version">, owner: string, connected: boolean, now: Date, leaseUntil: Date) {
    return (await this.query(`update channels set listener_until = ?, listening_since = ${connected ? "coalesce(listening_since, ?)" : "null"} where id = ? and version = ? and listener_owner = ? and state in ('on', 'waiting') returning id`,
      [leaseUntil, ...(connected ? [now] : []), id, version, owner])).length > 0;
  }
  async releaseListener(id: string, owner: string) {
    await this.query("update channels set listener_owner = null, listener_until = null, listening_since = null where id = ? and listener_owner = ?", [id, owner]);
  }

  // ---- links

  async findAccount(organizationId: string, id: string) {
    const row = await this.em.findOne(ChannelAccountEntity, { id, organizationId }, { refresh: true });
    return row ? accountRecord(row) : undefined;
  }
  async lockAccount(organizationId: string, id: string) {
    await this.lockChannels("organization_id = ?", [organizationId]);
    return this.findAccount(organizationId, id);
  }
  async accountsOf(organizationId: string, membershipIds: readonly string[]) {
    if (!membershipIds.length) return [];
    return (await this.em.find(ChannelAccountEntity, { organizationId, membershipId: { $in: [...membershipIds] }, state: { $in: ["pending", "linked"] } }, { refresh: true, orderBy: { createdAt: "asc", id: "asc" } })).map(accountRecord);
  }
  async lastChoice(channelId: string, membershipId: string) {
    return (await this.query<{ notify: NotifyChoice }>("select notify from channel_accounts where channel_id = ? and membership_id = ? and state <> 'pending' order by updated_at desc, id limit 1", [channelId, membershipId]))[0]?.notify;
  }
  async triesToLink(channelId: string, membershipId: string, since: Date) {
    // One row for each time somebody asked. It stays when the link ends, and a link that was made has no wrong codes left to count.
    const [row] = await this.query<{ count: number; last: string | Date | null }>("select (count(*) + coalesce(sum(code_attempts), 0))::int as count, max(code_sent_at) as last from channel_accounts where channel_id = ? and membership_id = ? and created_at > ?", [channelId, membershipId, since]);
    return { count: row!.count, lastCodeAt: date(row!.last) };
  }
  async saveAccount(account: AccountRecord) {
    await this.lockChannels("organization_id = ?", [account.organizationId]);
    await this.query(`insert into channel_accounts (id, organization_id, channel_id, membership_id, state, external_id, label, address_json, notify, problem, pending_json, code_sent_at, code_attempts, created_at, updated_at)
      values (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?::jsonb, ?, ?, ?, ?) on conflict (id) do update set state = excluded.state, external_id = excluded.external_id, label = excluded.label, address_json = excluded.address_json,
        notify = excluded.notify, problem = excluded.problem, pending_json = excluded.pending_json, code_sent_at = excluded.code_sent_at, code_attempts = excluded.code_attempts, updated_at = excluded.updated_at`,
    [account.id, account.organizationId, account.channelId, account.membershipId, account.state, account.externalId, account.label && cut(storable(account.label), 200), account.address && JSON.stringify(account.address), account.notify,
      account.problem, account.pending && JSON.stringify(storable(account.pending)), account.codeSentAt, account.codeAttempts, account.createdAt, account.updatedAt]);
  }

  async link(pendingId: string, found: { externalId: string; address: Address | null; label: string }, now: Date) {
    await this.lockChannels(ofAccounts([pendingId]), [pendingId]);
    const [asked] = await this.query<{ channel_id: string; membership_id: string }>("select channel_id, membership_id from channel_accounts where id = ? and state = 'pending'", [pendingId]);
    if (!asked) return "gone";
    const linked = await this.query<{ id: string; membership_id: string }>("select id, membership_id from channel_accounts where channel_id = ? and state = 'linked' and (membership_id = ? or external_id = ?)",
      [asked.channel_id, asked.membership_id, found.externalId]);
    if (linked.some((row) => row.membership_id !== asked.membership_id)) return "taken";
    await this.end(linked.map(({ id }) => id), now);
    await this.query(`update channel_accounts set state = 'linked', external_id = ?, label = ?, address_json = ?::jsonb, problem = null, pending_json = null, code_sent_at = null, code_attempts = 0, updated_at = ? where id = ?`,
      [found.externalId, cut(storable(found.label), 200), found.address && JSON.stringify(found.address), now, pendingId]);
    return "linked";
  }
  async endLinks(accountIds: readonly string[], now: Date) {
    if (!accountIds.length) return 0;
    await this.lockChannels(ofAccounts(accountIds), accountIds);
    return this.end((await this.query(`select id from channel_accounts where id in (${marks(accountIds)}) and state <> 'ended'`, accountIds)).map(({ id }) => id), now);
  }
  private async end(accountIds: readonly string[], now: Date) {
    if (!accountIds.length) return 0;
    await this.query(`update channel_accounts set ${ENDED} where id in (${marks(accountIds)})`, [now, ...accountIds]);
    await this.refreshAccounts(accountIds, now);
    return accountIds.length;
  }

  async quietHours(organizationId: string, membershipId: string) { return (await this.em.findOne(MembershipEntity, { id: membershipId, organizationId }, { refresh: true }))?.quietHoursJson ?? null; }
  async setQuietHours(organizationId: string, membershipId: string, quiet: QuietHours | null) {
    await this.query("update memberships set quiet_hours_json = ?::jsonb where id = ? and organization_id = ?", [quiet && JSON.stringify(quiet), membershipId, organizationId]);
  }

  async destinations(organizationId: string, membershipIds: readonly string[]) {
    if (!membershipIds.length) return [];
    return this.query<Destination>(`select a.id as "accountId", a.channel_id as "channelId", c.kind, a.membership_id as "membershipId", a.notify, m.quiet_hours_json as "quietHours"
      from channel_accounts a join channels c on c.id = a.channel_id join memberships m on m.id = a.membership_id
      where a.organization_id = ? and a.membership_id in (${marks(membershipIds)}) and a.state = 'linked' and c.state in ('on', 'waiting', 'checking', 'broken') and (c.kind <> 'email' or a.problem is null)
      order by a.id`, [organizationId, ...membershipIds]);
  }

  // ---- messages

  async plan(deliveries: readonly NewDelivery[], now: Date) {
    const known = new Set<string>();
    if (!deliveries.length) return known;
    const organizations = [...new Set(deliveries.map(({ organizationId }) => organizationId))];
    // Whoever turned a channel off meanwhile has given up already what was not sent.
    const working = new Set((await this.lockChannels(`organization_id in (${marks(organizations)})`, organizations)).filter(({ state }) => !TURNED_OFF.has(state)).map(({ id }) => id));
    for (const next of deliveries.filter(({ channelId }) => working.has(channelId))) {
      const written = await this.query(`insert into channel_deliveries as d (id, organization_id, channel_id, account_id, kind, notification_id, request_id, revision, click_key, status, priority, messages_json, available_at, give_up_at, error_code, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, '[]'::jsonb, ?, ?, ?, ?, ?)
        on conflict (${next.kind === "card" ? "account_id, request_id, revision" : next.kind === "notice" ? "account_id, notification_id" : "id"}) do update set status = 'pending', priority = 1, attempts = 0, reply = null,
          error_code = excluded.error_code, available_at = excluded.available_at, give_up_at = excluded.give_up_at, updated_at = excluded.updated_at
          where (d.status = 'skipped' or (d.status = 'failed' and d.error_code is distinct from 'unclear')) and d.${UNSENT} returning id`,
      [randomUUID(), next.organizationId, next.channelId, next.accountId, next.kind, next.notificationId, next.requestId, next.revision, randomUUID(), next.availableAt, next.giveUpAt, next.waits ?? null, now, now]);
      // One that still waits says what is true when it goes out.
      if (!written.length && (await this.query(`select id from channel_deliveries where account_id = ? and ${next.kind === "card" ? "request_id = ? and revision = ?" : "notification_id = ?"} and not (status = 'pending' and ${UNSENT})`,
        [next.accountId, ...(next.kind === "card" ? [next.requestId, next.revision] : [next.notificationId])])).length) known.add(next.accountId);
    }
    return known;
  }

  async busyWith(agentId: string, accountIds: readonly string[]) {
    if (!accountIds.length) return new Map<string, Date>();
    const rows = await this.query<{ account_id: string; at: string | Date }>(`select account_id, at from (select d.account_id, coalesce(d.sent_at, d.available_at) as at,
        row_number() over (partition by d.account_id order by coalesce(d.sent_at, d.available_at) desc) as place
      from channel_deliveries d join decision_requests r on r.id = d.request_id
      where d.account_id in (${marks(accountIds)}) and r.agent_id = ? and d.status <> 'skipped') ranked where place = ?`, [...accountIds, agentId, MAX_CARDS_PER_HOUR]);
    return new Map(rows.map((row) => [row.account_id, new Date(row.at)]));
  }

  /** Raises `wanted` of the messages that wait or have a copy on the platform. The others keep their time, so quiet hours hold. */
  private async touch(which: string, args: readonly unknown[], now: Date, priority = "least(priority, 2)") {
    return (await this.query(`update channel_deliveries set wanted = wanted + 1, reply = null, priority = ${priority}, updated_at = ?, attempts = case when status = 'sending' then attempts else 0 end,
        give_up_at = case when ${UNSENT} then give_up_at else greatest(give_up_at, ?::timestamptz) end, available_at = case when ${UNSENT} then available_at else ?::timestamptz end,
        status = case when status = 'sending' then status else 'pending' end
      where ${which} and kind = 'card' and (status in ('pending', 'sending') or messages_json <> '[]'::jsonb) returning id`,
    [now, after(now, UPDATE_FOR_MS), now, ...args])).length;
  }
  async refreshRequest(organizationId: string, requestId: string, now: Date) {
    await this.lockChannels("organization_id = ?", [organizationId]);
    return this.touch("organization_id = ? and request_id = ?", [organizationId, requestId], now);
  }
  async refreshAccounts(accountIds: readonly string[], now: Date) {
    if (!accountIds.length) return 0;
    await this.lockChannels(ofAccounts(accountIds), accountIds);
    // Somebody may have years of closed cards. They wait behind everything else, unless they waited for another reason already.
    return this.touch(`account_id in (${marks(accountIds)})`, accountIds, now, `case when ${OPEN} then least(priority, 2) when status in ('pending', 'sending') then priority else 3 end`);
  }
  async refresh(deliveryId: string, now: Date) {
    await this.lockChannels(OF_DELIVERY, [deliveryId]);
    await this.touch("id = ?", [deliveryId], now);
  }

  /** Locks no channel, because it waits for nobody: what somebody else holds is left for the next round. */
  async lookAgain(before: Date, limit: number, now: Date) {
    // A card that was read before its request changed may be settled after that. Looking at it moves its time on, so a closed one is taken three times at most.
    const seen = await this.query(`update channel_deliveries set updated_at = ? where id in (select d.id from decision_requests r join channel_deliveries d on d.request_id = r.id
      where d.status in ('sent', 'failed') and d.messages_json <> '[]'::jsonb
        and ((r.status in ('pending', 'changes_requested') and d.updated_at < ?) or (r.updated_at > ? and (d.updated_at < r.updated_at
          or (r.status not in ('pending', 'changes_requested') and d.updated_at < r.updated_at + interval '2 minutes' and d.updated_at < ?))))
      order by d.updated_at limit ? for update of d skip locked) returning id`, [now, before, after(now, -UPDATE_FOR_MS), after(now, -MINUTE), limit]);
    return this.deliveries(seen);
  }

  private async deliveries(rows: ReadonlyArray<{ id: string }>) {
    return rows.length ? (await this.em.find(ChannelDeliveryEntity, { id: { $in: rows.map(({ id }) => id) } }, { refresh: true, orderBy: { availableAt: "asc", id: "asc" } })).map(deliveryRecord) : [];
  }

  async claim(kind: PersonalChannelKind, owner: string, now: Date, leaseUntil: Date, { pace, notices }: { pace: ChannelAdapter["pace"]; notices: number }) {
    // One worker at a time chooses for a channel, and only among those it holds. One that somebody else holds is left for the next round:
    // whoever waits for it would hold up the channels of every other organization meanwhile.
    const held = (await this.query("select id from channels where kind = ? and state in ('on', 'closing') for no key update skip locked", [kind])).map(({ id }) => id);
    if (!held.length) return [];
    // A card of priority 0, of the person who pressed, may go one step early. The next of them waits for a step of its own, and everything else for the pace.
    const [next] = await this.query<{ id: string; account_id: string; channel_id: string; kind: DeliveryRecord["kind"]; priority: number; is_new: boolean }>(`select d.id, d.account_id, d.channel_id, d.kind, d.priority, d.messages_json = '[]'::jsonb as is_new
      from channel_deliveries d join channels c on c.id = d.channel_id
      where c.id in (${marks(held)}) and (c.state = 'on' or (c.state = 'closing' and d.messages_json <> '[]'::jsonb))
        and ((d.status = 'pending' and d.available_at <= ?) or (d.status = 'sending' and d.lease_until <= ?))
        and case when d.messages_json = '[]'::jsonb
          then (c.post_after is null or c.post_after <= ?) and not exists (select 1 from channel_deliveries p where p.account_id = d.account_id and p.sent_at > ?)
          else c.update_after is null or c.update_after <= case when d.priority = 0 and (c.early_after is null or c.early_after <= ?) then ?::timestamptz else ?::timestamptz end end
        and not exists (select 1 from channel_deliveries o where o.account_id = d.account_id and o.status = 'sending' and o.lease_until > ? and o.id <> d.id)
      order by d.priority, d.available_at, d.id limit 1 for update of d skip locked`, [...held, now, now, now, after(now, -1000), now, after(now, pace.updateMs), now, now]);
    if (!next) return [];
    // Also what is due within a minute: notices by mail wait that long on purpose, and one mail is better than two. And the rest of a mail whose worker went away.
    const more = next.kind === "notice" && next.is_new && notices > 1 ? await this.query(`select id from channel_deliveries where account_id = ? and id <> ? and kind = 'notice' and ${UNSENT}
      and (status = 'pending' and available_at <= ? or status = 'sending' and lease_until <= ?) order by available_at, id limit ? for update skip locked`, [next.account_id, next.id, after(now, MINUTE), now, notices - 1]) : [];
    if (next.is_new) await this.query("update channels set post_after = ? where id = ?", [after(now, pace.postMs), next.channel_id]);
    // From what is stored, because a card of priority 0 may be early.
    else await this.query(`update channels set update_after = greatest(update_after, ?::timestamptz) + ? * interval '1 millisecond'${next.priority === 0 ? ", early_after = ?" : ""} where id = ?`,
      [now, pace.updateMs, ...(next.priority === 0 ? [after(now, pace.updateMs)] : []), next.channel_id]);
    const ids = [next.id, ...more.map(({ id }) => id)];
    // Nobody knows what became of a new message whose worker went away. So it counts like a call without an answer, and nobody gets a third copy.
    return this.deliveries(await this.query(`update channel_deliveries set status = 'sending', lease_owner = ?, lease_until = ?, attempts = attempts + 1,
      error_code = case when status = 'sending' and ${UNSENT} then case when error_code = 'unclear' then 'gave_up' else 'unclear' end else error_code end where id in (${marks(ids)}) returning id`, [owner, leaseUntil, ...ids]));
  }

  async settle(owner: string, delivery: DeliveryRecord, { row, channel, account }: Settlement, now: Date) {
    const locked = await this.lockChannels("organization_id = ?", [delivery.organizationId]);
    const [stored] = await this.query<{ held: boolean; forgotten: boolean }>("select status = 'sending' and lease_owner = ? as held, wanted = 0 as forgotten from channel_deliveries where id = ?", [owner, delivery.id]);
    const copy = row.message && JSON.stringify([row.message]);
    if (!stored?.held) {
      // This call may have been the last to reach the platform, and then the card shows what this worker read, not what `shown` says.
      if (stored && !stored.forgotten) { if (copy) await this.query(`update channel_deliveries set messages_json = ${WITH_COPY}, updated_at = ? where id = ?`, [copy, copy, now, delivery.id]); await this.touch("id = ?", [delivery.id], now); }
      return { held: false, noted: false };
    }
    let noted = false;
    if (channel) {
      const { version, state, postAfter, updateAfter, ...changes } = channel;
      if (postAfter || updateAfter) await this.query("update channels set post_after = greatest(post_after, ?::timestamptz), update_after = greatest(update_after, ?::timestamptz) where id = ?", [postAfter ?? null, updateAfter ?? null, delivery.channelId]);
      noted = await this.note(delivery.channelId, { version, state }, changes, now);
    }
    if (account) {
      const { problem, address } = account;
      // Only a live link has an address; a link that ended meanwhile keeps nothing.
      await this.query(`update channel_accounts set problem = ${problem === undefined ? "problem" : "?"}, address_json = ${address === undefined ? "address_json" : "?::jsonb"}, updated_at = ? where id = ? and state <> 'ended'`,
        [...(problem === undefined ? [] : [problem]), ...(address === undefined ? [] : [address && JSON.stringify(address)]), now, delivery.accountId]);
    }
    const free = `lease_owner = null, lease_until = null, updated_at = ?, messages_json = ${copy ? WITH_COPY : "messages_json"}`, freeArgs = [now, ...(copy ? [copy, copy] : [])];
    if (row.status === "sent") await this.query(`update channel_deliveries set status = case when wanted > ? then 'pending' else 'sent' end, available_at = case when wanted > ? then ?::timestamptz else available_at end,
        priority = case when wanted > ? then priority else 2 end, shown = coalesce(?, shown), attempts = 0, error_code = ?, sent_at = coalesce(sent_at, ?),
        give_up_at = case when kind = 'card' then greatest(give_up_at, ?::timestamptz) else give_up_at end, ${free} where id = ?`,
      [delivery.wanted, delivery.wanted, now, delivery.wanted, row.shown ?? null, row.errorCode ?? null, now, after(now, UPDATE_FOR_MS), ...freeArgs, delivery.id]);
    else if (row.status === "pending") await this.query(`update channel_deliveries set status = 'pending', available_at = ?, attempts = attempts - ?, error_code = ${row.errorCode === undefined ? "error_code" : "?"}, ${free} where id = ?`,
      [row.availableAt ?? now, row.countAttempt === false ? 1 : 0, ...(row.errorCode === undefined ? [] : [row.errorCode]), ...freeArgs, delivery.id]);
    else await this.query(`update channel_deliveries set status = ?, error_code = ?, ${free} where id = ?`, [row.status, row.errorCode ?? null, ...freeArgs, delivery.id]);
    // Nobody will take a message again that never was sent, once its channel was turned off.
    if (TURNED_OFF.has(locked.find(({ id }) => id === delivery.channelId)!.state)) await this.query(`update channel_deliveries set status = 'skipped', error_code = null where id = ? and status = 'pending' and ${UNSENT}`, [delivery.id]);
    return { held: true, noted };
  }

  async byClickKey(channelId: string, clickKey: string) {
    if (!UUID.test(clickKey)) return undefined;
    const row = await this.em.findOne(ChannelDeliveryEntity, { channelId, clickKey }, { refresh: true });
    return row ? deliveryRecord(row) : undefined;
  }
  async answered(deliveryId: string, reply: ClickRefusal | null, copy: MessageRef | null, now: Date) {
    await this.lockChannels(OF_DELIVERY, [deliveryId]);
    const known = copy && JSON.stringify([copy]);
    await this.query(`update channel_deliveries set reply = ?, priority = 0, wanted = wanted + 1, attempts = case when status = 'sending' then attempts else 0 end, available_at = ?,
      give_up_at = greatest(give_up_at, ?::timestamptz), updated_at = ?, status = case when status = 'sending' then status else 'pending' end${known ? `, messages_json = ${WITH_COPY}` : ""} where id = ? and wanted > 0`,
    [reply, now, after(now, UPDATE_FOR_MS), now, ...(known ? [known, known] : []), deliveryId]);
  }

  async told(organizationId: string, requestId: string) {
    // A notice counts only where a person has no card. Of several, the first that went out says since when they know of it, else one still waits, else the last was given up.
    const rows = await this.query<Omit<ToldRow, "sentAt" | "dueAt"> & { sentAt: string | Date | null; dueAt: string | Date | null }>(`select u.display_name as name, c.kind, d.revision, d.status, d.error_code as "errorCode", d.sent_at as "sentAt",
        case when d.status in ('pending', 'sending') and c.state <> 'off' then d.available_at end as "dueAt"
      from (select d.*, a.membership_id from channel_deliveries d join channel_accounts a on a.id = d.account_id where d.request_id = ?
        union all select * from (select distinct on (a.membership_id, d.channel_id) d.*, a.membership_id from notifications n join channel_deliveries d on d.notification_id = n.id join channel_accounts a on a.id = d.account_id
          where n.organization_id = ? and n.subject_id = ? and not exists (select 1 from channel_deliveries k join channel_accounts o on o.id = k.account_id where k.request_id = n.subject_id and k.channel_id = d.channel_id and o.membership_id = a.membership_id)
          order by a.membership_id, d.channel_id, d.sent_at, d.status in ('pending', 'sending') desc, d.created_at desc) notice) d
        join channels c on c.id = d.channel_id join memberships m on m.id = d.membership_id join users u on u.id = m.user_id
      where d.organization_id = ? order by d.revision nulls last, d.created_at, u.display_name, d.id`, [requestId, organizationId, requestId, organizationId]);
    return rows.map((row) => ({ ...row, sentAt: date(row.sentAt), dueAt: date(row.dueAt) }));
  }
  async refusedInARow(channelId: string) {
    const [found] = await this.query<{ people: number; things: number }>(`select count(distinct d.account_id)::int as people, count(distinct coalesce(d.request_id, d.notification_id))::int as things
      from channel_deliveries d join channels c on c.id = d.channel_id where d.channel_id = ? and d.status = 'failed' and d.error_code = 'message_refused' and d.${UNSENT} and d.updated_at >= c.updated_at
        and d.updated_at > coalesce((select max(sent_at) from channel_deliveries where channel_id = ?), '-infinity')`, [channelId, channelId]);
    return found!;
  }
  async notSent(channelId: string, limit: number) {
    const rows = await this.query<Omit<NotSentRow, "at"> & { at: string | Date }>(`select d.id, u.display_name as name, coalesce(r.title, n.title, 'Link code') as what, d.error_code as "errorCode", d.updated_at as at
      from channel_deliveries d join channel_accounts a on a.id = d.account_id join memberships m on m.id = a.membership_id join users u on u.id = m.user_id
        left join decision_requests r on r.id = d.request_id left join notifications n on n.id = d.notification_id
      where d.channel_id = ? and d.status = 'failed' and d.${UNSENT} order by d.updated_at desc, d.id limit ?`, [channelId, limit]);
    return rows.map((row) => ({ ...row, at: new Date(row.at) }));
  }
  async deleteOld(before: Date, limit: number) {
    return (await this.query(`delete from channel_deliveries where id in (select id from channel_deliveries where status in ('pending', 'sending', 'sent', 'failed', 'skipped') and updated_at < ? limit ? for update skip locked) returning id`, [before, limit])).length;
  }
}
