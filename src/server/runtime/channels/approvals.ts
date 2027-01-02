import type { MikroORM } from "@mikro-orm/core";
import type { AgentApprovalsView } from "../../../shared/agent-approvals";
import type { ToldView } from "../../../shared/channel-types";
import { DatabaseChannelRepository } from "../../adapters/db/channel-repository";
import { MikroOrmDecisionRepository } from "../../adapters/db/decision-repository";
import { TeamEntity } from "../../adapters/db/entities";
import { membersWithGrants } from "../../adapters/db/member-access";
import { withJobEntityManager } from "../../adapters/db/orm";
import { createPersistenceRepositories } from "../../adapters/db/repositories";
import type { PersonActor } from "../../application/ports/actor";
import type { ToldRow } from "../../application/ports/channels";
import { isAdministrator } from "../../application/services/authorization";
import { audienceFor } from "../../domain/audience";
import { kindAllowed, MAX_OUTSIDE, wants, type ChannelsAllowed, type PersonalChannelKind } from "../../domain/channel-model";
import { openRequest } from "../../domain/decision-model";
import { accessFor } from "../access";
import { approvalTeam, eligibleMembers } from "../reviewers";
import { channelsAllowed } from "./config";
import { channelPorts } from "./ports";

type Options = { orm?: MikroORM; allowed?: ChannelsAllowed };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERSONAL: readonly PersonalChannelKind[] = ["slack", "teams", "email"];

/**
 * Who would be told now about a new approval of an agent, by the rule that the fan-out follows, and what an administrator set for it. For people
 * who may operate the agent. Undefined when it is not there for this person. Null when there is nothing to show: no channel reaches people on
 * this installation, and no team is told first.
 */
export async function readApprovalAudience(actor: PersonActor, agentId: string, { orm, allowed = channelsAllowed() }: Options = {}): Promise<AgentApprovalsView | null | undefined> {
  if (!UUID.test(agentId)) return undefined;
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor), { organizationId } = actor;
    const agent = await createPersistenceRepositories(em, access).agents.findById(organizationId, agentId);
    if (!agent?.enabled || !access.discovers(agentId)) return undefined;
    access.require(agentId, "operate");
    const kinds = PERSONAL.filter((kind) => kindAllowed(allowed, kind));
    if (!kinds.length && !agent.approvalTeamId) return null;

    const may = await eligibleMembers(em, organizationId, { agentId, skillId: null }, "operate"), names = new Map(may.map((member) => [member.membershipId, member.displayName]));
    // Nobody caused it and nobody is barred yet: that is known only once there is an approval.
    const input = { may: [...names.keys()], causedBy: null, assigned: null, team: await approvalTeam(em, organizationId, agentId), administrators: may.filter(({ role }) => role === "admin").map(({ membershipId }) => membershipId), expiresAt: null, now: new Date() };
    const { why, people, outside, widenAt } = audienceFor({ ...input, event: "approval.requested" });
    const links = (await new DatabaseChannelRepository(em).destinations(organizationId, outside)).filter((link) => kinds.includes(link.kind) && wants(link.notify, "approval.requested"));
    const channelsOf = (id: string) => kinds.filter((kind) => links.some((link) => link.membershipId === id && link.kind === kind));
    const skillOnly = (await membersWithGrants(em, organizationId, agentId)).some(({ membershipId, role, grants }) => !names.has(membershipId) && role === "operator" && grants.some((grant) => grant.permission === "operate"));
    const teams = isAdministrator(access.actor) ? await em.find(TeamEntity, { organizationId }, { orderBy: { name: "asc", id: "asc" } }) : undefined;
    const team = teams?.find(({ id }) => id === agent.approvalTeamId);
    return {
      kinds, shareAction: agent.shareAction ?? "never", skillOnly, why: why === "team" || why === "nobody" ? why : "everyone", total: people.length, outside: new Set(links.map((link) => link.membershipId)).size,
      others: widenAt ? audienceFor({ ...input, event: "approval.unanswered" }).people.length : 0,
      people: people.map((id) => ({ name: names.get(id)!, channels: channelsOf(id) })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_OUTSIDE),
      ...(teams ? { choice: { team: team ? { id: team.id, name: team.name, enabled: team.enabled } : null, teams: teams.filter(({ enabled }) => enabled).map(({ id, name }) => ({ id, name })) } } : {}),
    };
  }, orm);
}

/** It counts as sent once it went out, whatever became of a later change. */
const stateOf = ({ status, sentAt }: ToldRow): ToldView["sent"][number]["state"] => sentAt ? "sent" : status === "failed" ? "not_sent" : status === "skipped" ? "not_needed" : "waiting";

/**
 * Who was written to about an approval, on which channel and when. For people who may operate its agent, because it names others who may.
 * Undefined when there is no such approval for this person. Null when there is nothing to show: no channel reaches people on this
 * installation, and nothing was sent about it.
 */
export async function readTold(actor: PersonActor, requestId: string, { orm, allowed = channelsAllowed() }: Options = {}): Promise<ToldView | null | undefined> {
  if (!UUID.test(requestId)) return undefined;
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor), { organizationId } = actor;
    const request = await new MikroOrmDecisionRepository(em).findRequest(organizationId, requestId);
    if (!request || !access.allows(request.agentId, "read", request.skillId)) return undefined;
    access.require(request.agentId, "operate", request.skillId);
    const ports = channelPorts(em), rows = await ports.channels.told(organizationId, requestId);
    if (!rows.length && !PERSONAL.some((kind) => kindAllowed(allowed, kind))) return null;
    const waits = request.status === "pending" && openRequest(request, new Date()) && !request.assignedMembershipId;
    return {
      sent: rows.map((row) => ({ name: row.name, channel: row.kind, version: row.revision, state: stateOf(row), sentAt: row.sentAt?.toISOString() ?? null, dueAt: row.dueAt?.toISOString() ?? null, errorCode: row.errorCode })),
      everyoneElseAt: waits ? (await ports.everyoneElseAt(organizationId, requestId, request.currentRevision))?.toISOString() ?? null : null,
    };
  }, orm);
}
