import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { asking, pause, type ApprovalWorld } from "../../adapters/db/approvals.test.support";
import { channelStore } from "../../adapters/db/channels.test.support";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { fakeChannel, type FakeChannel } from "../../adapters/testing/fake-channel";
import type { PersonActor } from "../../application/ports/actor";
import type { ChannelPorts } from "../../application/ports/channels";
import { channelSecretPlace } from "../../application/ports/secret-box";
import type { AccountRecord, ChannelRecord, ChannelsAllowed, DeliveryRecord, PersonalChannelKind, ShareAction } from "../../domain/channel-model";
import type { NotificationEvent, NotificationKind } from "../../domain/notification-model";
import { enqueueNotificationEvent } from "../../application/services/notification-fanout";
import { createNotificationFanout } from "../notification-delivery";
import { createChannelDelivery } from "./delivery";
import { createChannelHealth } from "./health";
import { channelUnitOfWork } from "./ports";

export const ALLOWED: ChannelsAllowed = { webhook: false, slack: true, teams: false, emailHosts: ["smtp.example.com"], testOrigin: null };
export const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
type Row = { id: string; kind: DeliveryRecord["kind"]; status: DeliveryRecord["status"]; error_code: string | null; attempts: number; messages_json: unknown[]; who: string; revision: number | null; about: string | null; available_at: string | Date; request_id: string | null };

/** The environment of a process with channels. Call it before each test. */
export function channelEnvironment() {
  vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", ""); vi.stubEnv("A2A_AUTH_ORIGIN", "https://taskbay.test");
  vi.stubEnv("A2A_VAULT_KEYS", JSON.stringify({ k: "ab".repeat(32) })); vi.stubEnv("A2A_VAULT_ACTIVE_KEY", "k");
}

/** Slack and mail for the people of a world, with the real services on a clock that a test moves. */
export async function channelWorld(w: ApprovalWorld) {
  const store = channelStore(w.orm, w.org), box = new VaultSecretBox();
  for (const table of ["channel_deliveries", "channel_accounts", "channels"]) await store.sql(`delete from ${table}`);
  await store.sql("update outbox_messages set status = 'processed' where status = 'pending' and topic = 'notification.event'");
  await store.sql("update memberships set signed_in_at = now(), quiet_hours_json = null");
  for (const who of [w.admin, w.alice, w.bob, w.carol]) await w.enabled(who, true);
  await store.sql("update agents set enabled = true, approval_team_id = null, share_action = 'stated'");
  const before = new Set((await store.sql<{ id: string }>("select id from notifications")).map(({ id }) => id));
  let shift = 0;
  const clock = { now: () => new Date(Date.now() + shift) };
  const slack = fakeChannel("slack", { people: Object.fromEntries(["admin", "alice", "bob", "carol"].map((name) => [name, `U-${name}`])) }), email = fakeChannel("email");
  const fakes: Partial<Record<PersonalChannelKind, FakeChannel>> = { slack, email };
  const options = { orm: w.orm, allowed: ALLOWED, clock, adapters: { slack: slack.adapter, teams: undefined, email: email.adapter } };
  /** A channel that works, as an administrator would have set it up. */
  const open = async (kind: "slack" | "email", over: Partial<ChannelRecord> = {}) => {
    const id = randomUUID(), fake = fakes[kind]!;
    return store.channel(kind, { id, config: fake.channel.config, secret: await box.seal(channelSecretPlace({ organizationId: w.org, id }), fake.channel.secret), ...over });
  };
  const link = (channel: ChannelRecord, who: PersonActor, over: Partial<AccountRecord> = {}) => channel.kind === "email"
    ? store.run(async (channels) => { const account = store.newAccount(channel.id, who.membershipId, over), address = `${who.displayName}@example.com`; await channels.saveAccount(account); await channels.link(account.id, { externalId: address, address: { conversation: address }, label: address }, new Date()); return account.id; })
    : store.linked(channel.id, who.membershipId, `U-${who.displayName}`, over);
  const work = <T>(run: (ports: ChannelPorts) => Promise<T>) => channelUnitOfWork({ orm: w.orm }).run(run);
  const delivery = createChannelDelivery(options), health = createChannelHealth(options), still = new AbortController().signal;
  const pass = (ms: number) => { shift += ms; };
  /** Every event that is due now becomes rows. */
  const fan = async (channel?: Parameters<typeof createNotificationFanout>[0] extends infer O | undefined ? O extends { channel?: infer C } ? C : never : never) => {
    const fanout = createNotificationFanout({ orm: w.orm, allowed: ALLOWED, clock, ...(channel ? { channel } : {}) }); let events = 0;
    while (await fanout.runOne()) events++;
    return events;
  };
  /** Sends everything that is due, a second apart. Answers how many messages and changes that were. */
  const deliver = async (kind: PersonalChannelKind = "slack") => {
    for (let sent = 0, empty = 0; ;) { if (sent > 200) throw new Error("The same messages are sent again and again."); if (await delivery.runOne(kind, still)) { sent++; empty = 0; } else if (++empty > 1) return sent; else pass(1100); }
  };
  /** The queue knows no order between two events of the same millisecond, so the next one comes later. */
  const raise = async (event: NotificationEvent) => { await w.orm.em.fork().transactional((tx) => enqueueNotificationEvent(createPersistenceRepositories(tx).outbox, w.org, event, new Date())); await pause(); };
  /** Alice starts a task, and the agent asks for an approval. */
  const asked = async (title = "Refund order 1234", risk = "medium") => { const id = `ask-${randomUUID()}`; await w.send(w.alice, "start"); await w.run(asking(id, title, { risk })); return (await w.latest(id))!; };
  const share = (shareAction: ShareAction) => w.orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, { shareAction }, new Date()));
  /** The team that is told first. */
  const team = async (...members: PersonActor[]) => {
    const id = randomUUID();
    await store.sql("insert into teams (id, organization_id, name, enabled) values (?, ?, ?, true)", [id, w.org, `Team ${id}`]);
    for (const member of members) await store.sql("insert into team_memberships (id, team_id, membership_id) values (?, ?, ?)", [randomUUID(), id, member.membershipId]);
    await store.sql("update agents set approval_team_id = ? where id = ?", [id, w.agentId]);
    return id;
  };
  /** Every message on a channel, in the order in which it was planned. */
  const rows = (kind: PersonalChannelKind = "slack") => store.sql<Row>(`select d.*, u.display_name as who, n.kind as about from channel_deliveries d join channels c on c.id = d.channel_id join channel_accounts a on a.id = d.account_id join memberships m on m.id = a.membership_id join users u on u.id = m.user_id
    left join notifications n on n.id = d.notification_id where c.kind = ? order by d.created_at, u.display_name`, [kind]);
  const channelNow = async (id: string) => (await store.run((channels) => channels.findById(id)))!;
  /** What people were told in Taskbay since the test began. */
  const inbox = async (kind: NotificationKind, about?: string) => (await store.sql<{ id: string; who: string; title: string; body: string; link: string; read: boolean }>(`select n.id, u.display_name as who, n.title, n.body, n.link, r.read_at is not null as read from notification_recipients r join notifications n on n.id = r.notification_id
    join memberships m on m.id = r.membership_id join users u on u.id = m.user_id where n.kind = ? ${about ? "and (n.subject_id = ? or n.task_id = ?)" : ""} order by n.created_at, u.display_name`, about ? [kind, about, about] : [kind])).filter(({ id }) => !before.has(id));
  /** What one person sees in Slack, newest last. */
  const sees = (name: string) => slack.platform.messages().filter(({ ref }) => ref.conversation === `D-U-${name}`);
  const mails = (name: string) => email.platform.messages().filter(({ ref }) => ref.conversation === `${name}@example.com`);
  return { store, clock, pass, slack, email, options, open, link, work, delivery, health, fan, deliver, raise, asked, share, team, rows, channelNow, inbox, sees, mails, still, pause };
}
export type ChannelWorld = Awaited<ReturnType<typeof channelWorld>>;
