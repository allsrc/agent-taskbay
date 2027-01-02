import type { EntityManager, MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { MAX_OUTSIDE, type ChannelKind, type ChannelSettingsView, type ChannelsPageView, type NotSentView } from "../../../shared/channel-types";
import { DatabaseChannelRepository } from "../../adapters/db/channel-repository";
import { AgentEntity, MembershipEntity, TeamEntity, TeamMembershipEntity } from "../../adapters/db/entities";
import { membersWithGrants } from "../../adapters/db/member-access";
import { withJobEntityManager } from "../../adapters/db/orm";
import { VaultSecretBox } from "../../adapters/db/secret-box";
import { validateTargetUrl } from "../../adapters/outbound-http/url-safety";
import type { PersonActor } from "../../application/ports/actor";
import { channelSecretPlace } from "../../application/ports/secret-box";
import { AccessPolicy } from "../../application/services/access-policy";
import { authorize } from "../../application/services/authorization";
import { channelAllowed, missingSecrets } from "../../application/services/channels/channel-config";
import { ChannelError } from "../../application/services/channels/channel-error";
import { ChannelSettings } from "../../application/services/channels/settings";
import { kindAllowed, receivesBy, type ChannelRecord, type ChannelsAllowed, type Json } from "../../domain/channel-model";
import { accessFor } from "../access";
import { channelsAllowed, receivesAt } from "./config";
import { channelUnitOfWork } from "./ports";
import { operatorWebhook, webhookCounts, webhookTarget } from "./webhook";

type Options = { orm?: MikroORM; allowed?: ChannelsAllowed };
const KINDS: readonly ChannelKind[] = ["slack", "teams", "email", "webhook"];
const NOT_SENT_SHOWN = 50;

export const channelInputSchema = z.object({ config: z.record(z.string(), z.unknown()), secret: z.record(z.string(), z.unknown()).optional(), version: z.number().int().min(1).nullable() }).strict();
/** The kind that an address names. */
export function parseChannelKind(name: string): ChannelKind {
  const kind = KINDS.find((candidate) => candidate === name);
  if (!kind) throw new ChannelError("There is no such channel.", 404);
  return kind;
}

const mayCall = (url: string) => { try { validateTargetUrl(url); return true; } catch { return false; } };
export function createChannelSettings({ orm, allowed = channelsAllowed() }: Options = {}): ChannelSettings {
  return new ChannelSettings(channelUnitOfWork({ orm }), new VaultSecretBox(), allowed, { sets: (kind) => kind === "webhook" && operatorWebhook() !== null, mayCall });
}

/** Everything the channel pages of administrators show: states, settings and numbers. A secret appears only as "stored". */
export async function readChannels(actor: PersonActor, { orm, allowed = channelsAllowed() }: Options = {}): Promise<ChannelsPageView> {
  return withJobEntityManager(async (em) => {
    authorize((await accessFor(em, actor)).actor, "administer");
    const { organizationId } = actor, now = new Date(), channels = new DatabaseChannelRepository(em);
    const stored = await channels.list(organizationId), counts = await channels.counts(organizationId, now), personal = stored.filter(({ kind }) => kind !== "webhook");
    const views = await Promise.all(KINDS.map(async (kind): Promise<ChannelSettingsView> => {
      const channel = stored.find((candidate) => candidate.kind === kind);
      const view = { ...await viewOf(kind, channel, allowed, now), ...(channel && counts.get(channel.id)) };
      return kind === "webhook" ? webhookView(em, organizationId, view) : view;
    }));
    return { channels: views, anyAllowed: KINDS.some((kind) => kindAllowed(allowed, kind)),
      unattended: personal.filter((channel) => channel.state !== "off" && channelAllowed(allowed, channel) && channel.checkAt && now.getTime() - channel.checkAt.getTime() > 60_000).map(({ kind }) => kind),
      largeAudiences: personal.some(({ state }) => state !== "off") ? await largeAudiences(em, organizationId) : [] };
  }, orm);
}

async function viewOf(kind: ChannelKind, channel: ChannelRecord | undefined, allowed: ChannelsAllowed, now: Date): Promise<ChannelSettingsView> {
  const { config = {}, id = null } = channel ?? {}, setUp = Object.keys(config).length > 0, iso = (date: Date | null | undefined) => date?.toISOString() ?? null;
  const secret = channel?.secret ? await new VaultSecretBox().open(channelSecretPlace(channel), channel.secret).then((value) => value as Json, () => undefined) : {};
  // No worker looks at a webhook, so a secret that cannot be opened is found here.
  const unreadable = kind === "webhook" && channel?.state === "on" && !secret;
  return { kind, id, allowed: channel ? channelAllowed(allowed, channel) : kindAllowed(allowed, kind), state: !channel || !setUp ? "not_set_up" : unreadable ? "broken" : channel.state, source: "database", config,
    receivesAt: receivesAt({ id, kind, config }), hasSecret: setUp && (!secret || !missingSecrets(kind, config, secret).length), problem: unreadable ? "secret_unreadable" : channel?.problem ?? null,
    savedAt: iso(channel?.updatedAt), stateSince: iso(channel?.stateSince), heardAt: iso(channel?.heardAt), checkedAt: iso(channel?.checkedAt),
    connection: (kind === "slack" || kind === "teams") && receivesBy(config) === "connection" ? { since: channel?.listenerUntil && channel.listenerUntil > now ? iso(channel.listeningSince) : null } : null,
    linked: 0, waiting: 0, notSent: 0, openCards: 0, version: channel?.version ?? null, emailHosts: kind === "email" ? [...allowed.emailHosts] : [] };
}
/** Its messages wait in another queue, and the operator's variables win over what is stored. */
async function webhookView(em: EntityManager, organizationId: string, view: ChannelSettingsView): Promise<ChannelSettingsView> {
  const { pending, processing, failed } = await webhookCounts(em, organizationId), numbers = { ...view, waiting: pending + processing, notSent: failed };
  const operator = operatorWebhook();
  if (!operator) return numbers;
  const { on, host } = await webhookTarget(em, organizationId);
  return { ...numbers, id: null, allowed: true, state: operator === "unusable" ? "broken" : on ? "on" : "off", source: "environment", config: host ? { host } : {}, hasSecret: operator !== "unusable",
    problem: null, savedAt: null, stateSince: null, version: null };
}

/**
 * Agents whose approvals are announced in Taskbay only, because more than `MAX_OUTSIDE` people would get each message: those who may review, or
 * the agent's approval team if it has one.
 */
async function largeAudiences(em: EntityManager, organizationId: string): Promise<ChannelsPageView["largeAudiences"]> {
  const fresh = { disableIdentityMap: true } as const;
  if (await em.count(MembershipEntity, { organizationId, enabled: true, role: { $in: ["admin", "operator"] } }) <= MAX_OUTSIDE) return [];
  const agents = await em.find(AgentEntity, { organizationId, enabled: true }, fresh);
  const members = (await membersWithGrants(em, organizationId, agents.map(({ id }) => id))).map(({ grants, ...member }) => ({ id: member.membershipId, access: new AccessPolicy({ ...member, organizationId }, grants) }));
  const chosen = [...new Set(agents.flatMap(({ approvalTeamId }) => approvalTeamId ?? []))];
  const teams = chosen.length ? await em.find(TeamEntity, { id: { $in: chosen }, organizationId, enabled: true }, fresh) : [];
  const inTeam = new Set((teams.length ? await em.find(TeamMembershipEntity, { teamId: { $in: teams.map(({ id }) => id) } }, fresh) : []).map((link) => `${link.teamId} ${link.membershipId}`));
  return agents.flatMap((agent) => {
    const may = members.filter(({ access }) => access.allows(agent.id, "operate", null)), team = may.filter(({ id }) => inTeam.has(`${agent.approvalTeamId} ${id}`));
    const people = (team.length ? team : may).length;
    return people > MAX_OUTSIDE ? [{ agentId: agent.id, name: agent.nickname || agent.displayName || agent.cardUrl, people }] : [];
  });
}

/** What was given up, newest first: who did not get what, and why. Only for channels that write to people. */
export async function readNotSent(actor: PersonActor, kind: ChannelKind, { orm }: Options = {}): Promise<NotSentView[]> {
  return withJobEntityManager(async (em) => {
    authorize((await accessFor(em, actor)).actor, "administer");
    if (kind === "webhook") throw new ChannelError("A webhook writes to a program and not to people, so it has no such list.", 404);
    const channels = new DatabaseChannelRepository(em), channel = await channels.find(actor.organizationId, kind);
    return channel ? (await channels.notSent(channel.id, NOT_SENT_SHOWN)).map(({ id, name, what, errorCode, at }) => ({ id, person: name, what, errorCode, at: at.toISOString() })) : [];
  }, orm);
}
