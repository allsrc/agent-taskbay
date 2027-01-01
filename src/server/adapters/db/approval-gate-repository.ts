import type { EntityManager } from "@mikro-orm/core";
import type { ApprovalGate, ApprovedQuestion, Delivery, HeldTask, SendTarget, WaitingApproval } from "../../application/ports/approval-gate";
import type { DecisionRequestStatus } from "../../domain/decision-model";
import type { Contributor } from "../../domain/review-rule";
import { LANE_TOPIC, contextSql, laneSql } from "./conversation-sql";
import { TERMINAL_STATES_SQL } from "./task-state-sql";

/** A send with one of these may have reached the agent. */
const SENT = "('dispatching', 'succeeded', 'uncertain')";
/** The same, once its outcome cannot change any more. One that is still on its way may yet fail, and then it answered nothing. */
const SETTLED = "('succeeded', 'uncertain')";
/** A request `r` that waits for a decision. One argument: now. */
const OPEN = "r.status = 'pending' and r.expires_at > ?";
/** The agent of a task `t` asked for the approval `r` and has not been sent anything since. */
const UNANSWERED = `t.state = 'TASK_STATE_INPUT_REQUIRED' and r.requester_user_id is null and not exists (select 1 from task_commands c
  where c.task_id = t.id and c.action = 'send' and c.status in ${SETTLED} and c.created_at >= r.created_at)`;
const marks = (count: number) => Array(count).fill("?").join(", ");

/** Who sent the command `c`. Rows that the previous release wrote name them only in their audit fact, which is looked up for those alone. */
const SENDER = "coalesce(c.actor_user_id, (select a.actor_user_id from security_audit_events a where a.event_key = 'command:' || c.id::text))";
/** Approvals travel as commands too. Those are answers, not messages from the people who caused the work. */
const TYPED = "c.action = 'send' and not exists (select 1 from decision_executions x where x.command_id = c.id)";

/**
 * The unfinished tasks a message can reach: the ones it names or refers to, and every task in its conversation, also when it names only
 * another task of it. The tenant is ignored on purpose: an agent with one session per conversation may not look at it either.
 */
function reach(organizationId: string, agentId: string, { taskId, contextId, referenceTaskIds }: SendTarget) {
  const named = [taskId ?? "", ...referenceTaskIds];
  const context = contextSql("n.remote_context_id");
  return { args: [organizationId, agentId, ...named, agentId, contextId ?? "", agentId, taskId ?? ""],
    // Each part has an index to start from. An OR of them has none, and then every send reads all tasks of the agent.
    sql: `reach as (select t.id, t.state from tasks t where t.organization_id = ? and t.terminal_at is null and t.state not in ${TERMINAL_STATES_SQL} and t.id in (
        select n.id from tasks n where n.agent_id = ? and n.remote_task_id in (${marks(named.length)})
        union all select n.id from tasks n where n.agent_id = ? and ${context} = any(array(
          select ${contextSql("?")} union all select ${context} from tasks n where n.agent_id = ? and n.remote_task_id = ?))))` };
}

const REQUEST = "r.id, r.task_id, r.title, r.status, r.agent_id, r.skill_id, r.expires_at, r.requester_user_id is null as from_agent";
interface RequestRow { id: string; task_id: string; title: string; status: DecisionRequestStatus; agent_id: string; skill_id: string | null; expires_at: string | Date; from_agent: boolean }
const waiting = (row: RequestRow): WaitingApproval => ({ id: row.id, taskId: row.task_id, title: row.title, status: row.status, agentId: row.agent_id,
  skillId: row.skill_id, expiresAt: new Date(row.expires_at), fromAgent: row.from_agent });

export class DatabaseApprovalGate implements ApprovalGate {
  constructor(private readonly em: EntityManager) {}

  private query<Row>(sql: string, args: unknown[]) {
    return this.em.getConnection().execute(sql, args, "all", this.em.getTransactionContext()) as unknown as Promise<Row[]>;
  }

  async blocking(organizationId: string, agentId: string, target: SendTarget, now: Date, since?: Date) {
    const { sql, args } = reach(organizationId, agentId, target);
    // Without `since` the comparison with null is never true. A request that had already run out by then is not a change.
    return (await this.query<RequestRow>(`with ${sql} select ${REQUEST} from reach t join decision_requests r on r.task_id = t.id
      where (${OPEN}) or (r.updated_at > ?::timestamptz and not (r.status = 'expired' and r.expires_at <= ?::timestamptz))
      order by r.created_at, r.id`, [...args, now, since ?? null, since ?? null])).map(waiting);
  }

  async unanswered(organizationId: string, agentId: string, target: SendTarget) {
    const { sql, args } = reach(organizationId, agentId, target);
    return (await this.query<RequestRow>(`with ${sql} select distinct on (t.id) ${REQUEST} from reach t join decision_requests r on r.task_id = t.id
      where ${UNANSWERED}
      order by t.id, r.created_at desc`, args)).map(waiting);
  }

  /** Starts from the few requests that can hold something, not from the conversations of the tasks: an agent can have a great many of those. */
  async holding(organizationId: string, taskIds: readonly string[], now: Date) {
    const found = new Map<string, HeldTask>();
    if (!taskIds.length) return found;
    const holder = (condition: string) => `select distinct t.id, t.agent_id, t.remote_task_id, ${contextSql("t.remote_context_id")} as context
      from decision_requests r join tasks t on t.id = r.task_id
      where r.organization_id = ? and t.organization_id = ? and t.agent_id in (select agent_id from target) and t.terminal_at is null and t.state not in ${TERMINAL_STATES_SQL} and ${condition}`;
    const rows = await this.query<{ id: string; holder_id: string; open: boolean }>(`
      with target as (select id, agent_id, remote_task_id, ${contextSql("remote_context_id")} as context from tasks where organization_id = ? and id in (${marks(taskIds.length)})),
      open as (${holder(OPEN)}), unanswered as (${holder(UNANSWERED)}),
      holders as (select *, true as open from open union all select *, false from unanswered)
      select x.id, h.id as holder_id, h.open from target x join holders h on h.agent_id = x.agent_id and (h.remote_task_id = x.remote_task_id or h.context = x.context)
      order by x.id, h.id`, [organizationId, ...taskIds, organizationId, organizationId, now, organizationId, organizationId]);
    for (const row of rows) {
      const held = found.get(row.id) ?? { open: false, unanswered: [] };
      if (row.open) held.open = true; else held.unanswered.push(row.holder_id);
      found.set(row.id, held);
    }
    return found;
  }

  /**
   * Everyone whose message reached the agent since the last approval that did, whoever started the task, and whoever wrote a text that
   * someone else approved in that delivery. The earliest message comes first, so the first starter is the one who opened the task.
   * A message that named another task of the conversation belongs to that one (docs/security/threat-model.md). While nobody is known to have
   * started a task, everyone who wrote in its conversation counts.
   */
  async contributors(organizationId: string, taskIds: readonly string[]) {
    const found = new Map<string, Contributor[]>();
    if (!taskIds.length) return found;
    const rows = await this.query<{ task_id: string; user_id: string; started: boolean }>(`
      with subject as (select id, organization_id, agent_id, origin, remote_task_id, ${contextSql("remote_context_id")} as context, created_at from tasks where organization_id = ? and id in (${marks(taskIds.length)})),
      linked as ( -- a message belongs to the task it named, and to the task that shows it. Senders choose the message ID, so one that ended in another conversation is another message
        select t.id as task_id, c.id as command_id from subject t join task_commands c on c.task_id = t.id
        union
        select t.id, c.id from subject t join message_projections m on m.task_id = t.id and m.content_json->>'role' = 'user'
          join task_commands c on c.agent_id = t.agent_id and c.message_id = m.remote_message_id
        where not exists (select 1 from tasks o where o.id = (c.result_json->>'localId')::uuid and ${contextSql("o.remote_context_id")} <> t.context)
      ), conversation as ( -- the same task in a second row, and what the agent answered in the conversation without a task
        select t.id as task_id, c.id as command_id, o.remote_task_id = t.remote_task_id and c.created_at <= o.created_at as started,
          coalesce(o.remote_task_id = t.remote_task_id, false) or o.kind = 'message' and c.created_at >= t.created_at as certain
        from subject t join tasks o on o.organization_id = t.organization_id and o.agent_id = t.agent_id and ${contextSql("o.remote_context_id")} = t.context and o.id <> t.id
          join task_commands c on c.task_id = o.id
        union all -- a message whose answer was lost names its conversation only by its place in the queue
        select t.id, c.id, false, c.created_at >= t.created_at from subject t join outbox_messages q on q.topic = ${LANE_TOPIC} and q.ordering_key = ${laneSql("t.agent_id", "t.context")}
          join task_commands c on c.id = q.aggregate_id and c.task_id is null and c.status in ('dispatching', 'uncertain')
      ), delivered as ( -- approvals that reached the agent
        select r.task_id, d.created_at, d.reviewer_user_id, v.author_type, v.author_user_id, c.status
        from subject t join decision_requests r on r.task_id = t.id join decisions d on d.request_id = r.id join decision_revisions v on v.id = d.revision_id
          join decision_executions x on x.decision_id = d.id join task_commands c on c.id = x.command_id and c.status in ${SENT}
      ), caused as (
        select t.id as task_id, ${SENDER} as user_id, c.created_at,
          c.created_at <= t.created_at as started, true as certain -- accepted before the task existed here: it started it
        from linked l join subject t on t.id = l.task_id join task_commands c on c.id = l.command_id
        where ${TYPED} and c.status in ${SENT}
        union all
        select v.task_id, ${SENDER}, c.created_at, coalesce(v.started, false), v.certain
        from conversation v join task_commands c on c.id = v.command_id
        where ${TYPED} and c.status in ${SENT}
        union all
        select task_id, author_user_id, created_at, false, true from delivered where author_type = 'user' and author_user_id <> reviewer_user_id
        union all -- a first message whose outcome is not known yet, or never was
        select t.id, ${SENDER}, c.created_at, true, false from subject t join task_commands c on c.organization_id = t.organization_id and c.agent_id = t.agent_id
          and c.action = 'send' and c.status in ('dispatching', 'uncertain') and c.task_id is null and c.created_at between t.created_at - interval '1 day' and t.created_at
        where t.origin = 'discovered'
      )
      select s.task_id, s.user_id, bool_or(s.started) as started
      from caused s left join (select task_id, max(created_at) as since from delivered where status in ${SETTLED} group by task_id) round on round.task_id = s.task_id
      where s.user_id is not null and (s.started or round.since is null or s.created_at >= round.since)
        and (s.certain or not exists (select 1 from caused k where k.task_id = s.task_id and k.certain and k.started))
      group by s.task_id, s.user_id order by s.task_id, min(s.created_at), s.user_id`, [organizationId, ...taskIds]);
    for (const row of rows) found.set(row.task_id, [...found.get(row.task_id) ?? [], { userId: row.user_id, started: row.started }]);
    return found;
  }

  async unconfirmed(organizationId: string, agentId: string, { taskId, contextId, referenceTaskIds }: SendTarget, userId: string) {
    const named = [taskId ?? "", ...referenceTaskIds];
    return (await this.lost(`select '' as key, ?::uuid as agent_id, ${contextSql("?")} as context, null as task
      union select '', t.agent_id, ${contextSql("t.remote_context_id")}, t.remote_task_id from tasks t where t.organization_id = ? and t.agent_id = ? and t.remote_task_id in (${marks(named.length)})`,
    [agentId, contextId ?? "", organizationId, agentId, ...named], organizationId, userId)).length > 0;
  }

  async unconfirmedTasks(organizationId: string, taskIds: readonly string[], userId: string) {
    return new Set(taskIds.length ? await this.lost(`select t.id::text as key, t.agent_id, ${contextSql("t.remote_context_id")} as context, t.remote_task_id as task
      from tasks t where t.organization_id = ? and t.id in (${marks(taskIds.length)})`, [organizationId, ...taskIds], organizationId, userId) : []);
  }

  /**
   * The keys in `scope` where an answer of the agent to this person was lost, and nothing was learned since. A task is known again once it
   * was read. A message that named only the conversation may have started a task, so that takes a new task there, the message in one, or
   * somebody else's message that was answered.
   */
  private async lost(scope: string, args: unknown[], organizationId: string, userId: string) {
    return (await this.query<{ key: string }>(`with scope as (${scope}), lost as (
        select s.key, s.agent_id, s.context, c.task_id, c.message_id, c.created_at, c.updated_at from scope s
          join outbox_messages q on q.topic = ${LANE_TOPIC} and q.ordering_key = ${laneSql("s.agent_id", "coalesce(s.context, s.task)")}
          join task_commands c on c.id = q.aggregate_id and c.status = 'uncertain'
        where ${TYPED} and ${SENDER} = ?
      )
      select distinct l.key from lost l where not exists (select 1 from tasks t where t.id = l.task_id and (t.updated_at > l.updated_at or exists (select 1 from sync_cursors y
          where y.organization_id = t.organization_id and y.agent_id = t.agent_id and y.tenant = t.tenant and y.resource_key = t.id::text and y.last_synced_at > l.updated_at)))
        and (l.task_id is not null or not exists (select 1 from tasks t where t.organization_id = ? and t.agent_id = l.agent_id and ${contextSql("t.remote_context_id")} = l.context
          and (t.created_at > l.created_at or exists (select 1 from message_projections m where m.task_id = t.id and m.remote_message_id = l.message_id)
            or exists (select 1 from task_commands o where o.task_id = t.id and o.action = 'send' and o.status = 'succeeded' and o.created_at > l.created_at and o.actor_user_id <> ?))))`,
    [...args, userId, organizationId, userId])).map(({ key }) => key);
  }

  async sender(commandId: string) {
    const rows = await this.query<{ user_id: string | null }>(`select ${SENDER} as user_id from task_commands c where c.id = ?`, [commandId]);
    return rows[0]?.user_id ?? null;
  }

  async delivery(commandId: string): Promise<Delivery | undefined> {
    const [row] = await this.query<{ request_id: string; reviewer_membership_id: string }>(`select d.request_id, d.reviewer_membership_id
      from decision_executions x join decisions d on d.id = x.decision_id where x.command_id = ?`, [commandId]);
    return row && { requestId: row.request_id, reviewerMembershipId: row.reviewer_membership_id };
  }

  async approvedQuestion(commandId: string): Promise<ApprovedQuestion | undefined> {
    const [row] = await this.query<{ task_id: string; asked_at: string | Date }>(`select r.task_id, case when r.requester_user_id is null then r.created_at else d.created_at end as asked_at
      from decision_executions x join decisions d on d.id = x.decision_id join decision_requests r on r.id = d.request_id where x.command_id = ?`, [commandId]);
    return row && { taskId: row.task_id, askedAt: new Date(row.asked_at) };
  }
}
