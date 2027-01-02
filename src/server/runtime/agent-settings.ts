import type { MikroORM } from "@mikro-orm/core";
import { z } from "zod";
import { withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { DatabaseTeamRepository } from "../adapters/db/people-repository";
import type { PersonActor } from "../application/ports/actor";
import { authorize } from "../application/services/authorization";
import type { AuditAction } from "../../shared/audit-actions";
import type { JsonValue } from "../domain/persistence-model";
import { DEFAULT_TASK_DISCOVERY_HISTORY_DAYS, DEFAULT_TASK_DISCOVERY_MODE, MAX_TASK_DISCOVERY_HISTORY_DAYS, TASK_DISCOVERY_MODES, effectiveTaskDiscovery,
  type TaskDiscoveryMode } from "../domain/discovery-mode";
import { assertNicknameFree, NicknameTakenError, normalizeNickname } from "../domain/agent-label";
import { SHARE_ACTIONS } from "../domain/channel-model";
import { accessFor } from "./access";
import { taskDiscoveryCap } from "./runtime-config";
import { startAutomaticDiscovery } from "./discovery-cursors";

/** Per-agent settings an administrator can change. Fields are added as features need them; unknown fields are refused. */
export const agentSettingsSchema = z.object({
  extensionOverride: z.boolean().optional(),
  streamReplaysChunks: z.boolean().optional(),
  /** Empty or null clears it. */
  nickname: z.string().max(100).nullable().optional(),
  taskDiscovery: z.enum(TASK_DISCOVERY_MODES as [TaskDiscoveryMode, ...TaskDiscoveryMode[]]).optional(),
  taskDiscoveryHistoryDays: z.number().int().min(0).max(MAX_TASK_DISCOVERY_HISTORY_DAYS).optional(),
  /** The team that hears of approvals first. Null: everyone who may review. */
  approvalTeamId: z.string().uuid().nullable().optional(),
  /** How much of its approvals is shown in Slack and Teams, and with it whether they can be decided there. */
  shareAction: z.enum(SHARE_ACTIONS).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "At least one setting is required.");
export type AgentSettingsChange = z.infer<typeof agentSettingsSchema>;

export class AgentSettingsError extends Error {
  constructor(message: string, readonly status: number, readonly kind?: string) { super(message); }
}

const rank: Record<TaskDiscoveryMode, number> = { off: 0, browse: 1, auto: 2 };

/** Applies a settings change to one agent of the person's organization and records who did it. For administrators only. */
export async function changeAgentSettings(actor: PersonActor, agentId: string, change: AgentSettingsChange, orm?: MikroORM) {
  await withRequestEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    authorize(access.actor, "administer");
    const ports = createPersistenceRepositories(transaction, access);
    const audit = new DatabaseAuditLog(transaction);
    const record = (action: AuditAction, data?: Record<string, JsonValue>) => audit.append(actor.organizationId, access.actor, { action, targetId: agentId, agentId, data });
    const agent = await ports.agents.findById(actor.organizationId, agentId);
    if (!agent) throw new AgentSettingsError("Unknown agent.", 404);
    const now = new Date();
    if (change.nickname !== undefined) {
      let nickname: string | null;
      try {
        nickname = normalizeNickname(change.nickname);
        if (nickname) assertNicknameFree(await ports.agents.listByOrganization(actor.organizationId), agentId, nickname);
      } catch (error) {
        throw new AgentSettingsError(error instanceof Error ? error.message : "Invalid nickname.", error instanceof NicknameTakenError ? 409 : 400, error instanceof NicknameTakenError ? "nickname_taken" : undefined);
      }
      await ports.agents.setNickname(actor.organizationId, agentId, nickname, now);
      await (nickname ? record("agent.nickname.set", { nickname }) : record("agent.nickname.cleared"));
    }
    if (change.streamReplaysChunks !== undefined) {
      await ports.agents.setStreamReplaysChunks(actor.organizationId, agentId, change.streamReplaysChunks, now);
      await record(change.streamReplaysChunks ? "agent.stream_replay.enabled" : "agent.stream_replay.disabled");
    }
    if (change.extensionOverride !== undefined) {
      await ports.agents.setExtensionOverride(actor.organizationId, agentId, change.extensionOverride, now);
      await record(change.extensionOverride ? "agent.extension.override" : "agent.extension.override.removed");
    }
    if (change.taskDiscovery !== undefined || change.taskDiscoveryHistoryDays !== undefined) {
      const cap = taskDiscoveryCap();
      if (change.taskDiscovery !== undefined && rank[change.taskDiscovery] > rank[cap])
        throw new AgentSettingsError(`This deployment allows task discovery up to “${cap}” (A2A_TASK_DISCOVERY).`, 409, "discovery_capped");
      const enteringAuto = change.taskDiscovery === "auto" && agent.taskDiscovery !== "auto";
      await ports.agents.setTaskDiscovery(actor.organizationId, agentId, {
        ...(change.taskDiscovery !== undefined ? { taskDiscovery: change.taskDiscovery } : {}),
        ...(change.taskDiscoveryHistoryDays !== undefined ? { taskDiscoveryHistoryDays: change.taskDiscoveryHistoryDays } : {}),
        // Entering automatic mode clears a pause left by its limit.
        ...(enteringAuto ? { taskDiscoveryPausedReason: null } : {}),
      }, now);
      // Switching automatic discovery on gives the worker something to claim, and restarts anything that had stopped.
      if (enteringAuto) await startAutomaticDiscovery(transaction, actor.organizationId, agentId, true);
      if (change.taskDiscovery !== undefined && change.taskDiscovery !== (agent.taskDiscovery ?? DEFAULT_TASK_DISCOVERY_MODE))
        await record("task.discovery.mode_changed", { mode: change.taskDiscovery });
      const days = change.taskDiscoveryHistoryDays;
      if (days !== undefined && days !== (agent.taskDiscoveryHistoryDays ?? DEFAULT_TASK_DISCOVERY_HISTORY_DAYS)) await record("task.discovery.history_changed", { days });
    }
    const { approvalTeamId, shareAction } = change, before = { team: agent.approvalTeamId ?? null, share: agent.shareAction ?? "never" };
    if (approvalTeamId !== undefined && approvalTeamId !== before.team) {
      const teams = new DatabaseTeamRepository(transaction), find = async (id: string | null) => id ? teams.find(actor.organizationId, id) : undefined;
      const team = await find(approvalTeamId);
      if (approvalTeamId && !team) throw new AgentSettingsError("Unknown team.", 404, "unknown_team");
      // It would tell nobody first. One that is disabled later stays, and counts as none until it is enabled again.
      if (team && !team.enabled) throw new AgentSettingsError("This team is disabled. Enable it first.", 409, "team_disabled");
      await ports.agents.setApprovals(actor.organizationId, agentId, { approvalTeamId }, now);
      const previous = await find(before.team);
      await record("agent.approval_team_changed", { ...(team ? { teamId: team.id, teamName: team.name } : {}), ...(previous ? { previousTeamId: previous.id, previousName: previous.name } : {}) });
    }
    if (shareAction !== undefined && shareAction !== before.share) {
      await ports.agents.setApprovals(actor.organizationId, agentId, { shareAction }, now);
      await record("agent.share_action_changed", { from: before.share, to: shareAction });
    }
  }), orm);
}

export type DiscoveryListing = "supported" | "unsupported" | "unknown";
export interface DiscoveryStatus {
  mode: TaskDiscoveryMode;
  effectiveMode: TaskDiscoveryMode;
  /** The highest mode this deployment allows (`A2A_TASK_DISCOVERY`). */
  cap: TaskDiscoveryMode;
  historyDays: number;
  pausedReason: string | null;
  listing: DiscoveryListing;
  /** Automatic discovery only; null in the other modes. */
  auto: { lastCheckedAt: string | null; lastFullSweepAt: string | null; foundTotal: number } | null;
  /** Whether the caller may browse and track this agent's tasks now. */
  canBrowse: boolean;
}

/** What an agent's task discovery is doing, for the agent page. Contains no agent-supplied text. */
export async function readDiscoveryStatus(actor: PersonActor, agentId: string, orm?: MikroORM): Promise<DiscoveryStatus | undefined> {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const ports = createPersistenceRepositories(em, access);
    const agent = await ports.agents.findById(actor.organizationId, agentId);
    if (!agent?.enabled || !access.discovers(agentId)) return undefined;
    const cap = taskDiscoveryCap();
    const mode = agent.taskDiscovery ?? DEFAULT_TASK_DISCOVERY_MODE;
    const effectiveMode = effectiveTaskDiscovery(mode, cap);
    const cursors = await ports.syncCursors.listCursors(actor.organizationId, agentId);
    const latest = (values: Array<Date | null>) => values.filter((value): value is Date => value !== null).sort((a, b) => b.getTime() - a.getTime())[0]?.toISOString() ?? null;
    const listing: DiscoveryListing = cursors.some((cursor) => cursor.status === "unsupported") ? "unsupported" : cursors.some((cursor) => cursor.lastSyncedAt) ? "supported" : "unknown";
    return {
      mode, effectiveMode, cap, historyDays: agent.taskDiscoveryHistoryDays ?? DEFAULT_TASK_DISCOVERY_HISTORY_DAYS, pausedReason: agent.taskDiscoveryPausedReason ?? null, listing,
      auto: effectiveMode === "auto" ? { lastCheckedAt: latest(cursors.map((cursor) => cursor.lastSyncedAt ?? null)), lastFullSweepAt: latest(cursors.map((cursor) => cursor.lastFullSweepAt ?? null)),
        foundTotal: await ports.tasks.countDiscovered(actor.organizationId, agentId) } : null,
      canBrowse: effectiveMode !== "off" && access.allows(agentId, "operate", null),
    };
  }, orm);
}
