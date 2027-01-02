import type { EntityManager } from "@mikro-orm/core";
import type { ApprovalGate, ApprovedQuestion, Delivery, HeldTask, LostAnswer, SendTarget, WaitingApproval } from "../../application/ports/approval-gate";
import type { DecisionRequestStatus } from "../../domain/decision-model";
import type { Contributor } from "../../domain/review-rule";
import { LANE_TOPIC, contextSql, laneSql } from "./conversation-sql";
import { sentSql } from "./sent-sql";
import { TERMINAL_STATES_SQL } from "./task-state-sql";

/** The agent got the command `c` and answered it. One that is on its way may yet fail, and one whose outcome is unknown may never have arrived. */
const DELIVERED = "c.status = 'succeeded'";
/** When the command `c` was sent. Rows of the previous release say only when it was accepted. */
const SENT_AT = "coalesce(c.dispatched_at, c.created_at)";
/** The command `c` was sent before the task `t` was stored here, so it may have started it. One that the agent refused did not. */
const BEFORE = `${SENT_AT} <= t.stored_at and c.status <> 'rejected'`;
/** A request `r` that waits for a decision. One argument: now. */
const OPEN = "r.status = 'pending' and r.expires_at > ?";
/** The agent of a task `t` asked for the approval `r` and has not been sent anything since. */
const UNANSWERED = `t.state = 'TASK_STATE_INPUT_REQUIRED' and r.requester_user_id is null and not exists (select 1 from task_commands c
  where c.task_id = t.id and c.action = 'send' and ${DELIVERED} and c.created_at >= r.created_at)`;
const marks = (count: number) => Array(count).fill("?").join(", ");

/** Who sent the command `c`. Rows that the previous release wrote name them only in their audit fact, which is looked up for those alone. */
const SENDER = "coalesce(c.actor_user_id, (select a.actor_user_id from security_audit_events a where a.event_key = 'command:' || c.id::text))";
/** Approvals travel as commands too. Those are answers, not messages from the people who caused the work. */
const TYPED = "c.action = 'send' and not exists (select 1 from decision_executions x where x.command_id = c.id)";
/** The cursor `y` by which the task `t` is read from the agent again and again, until it is finished. */
const CURSOR = "y.organization_id = t.organization_id and y.agent_id = t.agent_id and y.tenant = t.tenant and y.resource_key = t.id::text";
/**
 * The command `c` named another conversation than that of the task `t`, and something that is stored here belongs to it. If nothing does, the
 * agent may have given the conversation an ID of its own, so the command counts like one that named none. Until it is answered only the queue
 * says what it named.
 */
const NAMED_ELSEWHERE = `exists (select 1 from outbox_messages q join tasks k on k.agent_id = c.agent_id and ${contextSql("k.remote_context_id")} = q.payload_json->>'conversation'
          where q.aggregate_type = 'TaskCommand' and q.aggregate_id = c.id and q.payload_json->>'conversation' <> t.context)`;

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
    // An agent belongs to one organization. Naming it again here makes a database without statistics read all its tasks.
    const holder = (condition: string) => `select t.id, t.agent_id, t.remote_task_id, ${contextSql("t.remote_context_id")} as context, r.requester_user_id is null as from_agent
      from decision_requests r join tasks t on t.id = r.task_id
      where r.organization_id = ? and t.agent_id in (select agent_id from target) and t.terminal_at is null and t.state not in ${TERMINAL_STATES_SQL} and ${condition}`;
    const rows = await this.query<{ id: string; holder_id: string; open: boolean; asked: boolean }>(`
      with target as materialized (select id, agent_id, remote_task_id, ${contextSql("remote_context_id")} as context from tasks where organization_id = ? and id in (${marks(taskIds.length)})),
      holders as materialized (select h.*, true as open from (${holder(OPEN)}) h union all select h.*, false from (${holder(UNANSWERED)}) h)
      select x.id, h.id as holder_id, bool_or(h.open) as open, bool_or(h.from_agent) as asked from target x join holders h on h.agent_id = x.agent_id and (h.remote_task_id = x.remote_task_id or h.context = x.context)
      group by x.id, h.id order by x.id, h.id`, [organizationId, ...taskIds, organizationId, now, organizationId]);
    for (const row of rows) {
      const held = found.get(row.id) ?? { open: false, asked: [] };
      if (row.open) held.open = true;
      if (row.asked) held.asked.push(row.holder_id);
      found.set(row.id, held);
    }
    return found;
  }

  /**
   * Who caused the work on each task: whoever started it, and everyone whose message reached the agent since the last approval of the task
   * that was delivered. A message belongs to the task it named and to the one that answered it, and if there is neither, to every task of its
   * conversation (docs/security/threat-model.md).
   *
   * `message` finds the messages that have to do with a task t. Its parts have the numbers of this table.
   * - Counts: always, or only while nobody is known to have started t (`certain`).
   * - Start: how well it is known that the message started t. It is 0 for one that was sent after t was stored, or that the agent refused.
   *
   * | The message                                                                  | Counts  | Start |
   * | ---------------------------------------------------------------------------- | ------- | ----- |
   * | 1 named t, or t answered it                                                  | always  | 4     |
   * | 2 is in the history of t, and nothing says that it is another message:       |         |       |
   * |   - t answered it, though it named another task                              | always  | 4     |
   * |   - no answer to it is known                                                 | always  | 3     |
   * |   - the agent answered it directly                                           | always  | 2     |
   * |   - it named another task, or another one answered it                        | if open | 1     |
   * | 3 named another task of the conversation, or another one there answered it   | if open | 0     |
   * | 4 named the conversation, and the agent answered it directly                 | always  | 0     |
   * | 5 named the conversation and has no answer: lost, on its way, or refused     | always  | 0     |
   * | 6 lost or on its way, at most a day before t was found. It named the         | if open | 1     |
   * |   conversation, or none, or one that nothing stored here belongs to          |         |       |
   *
   * `caused` names the people: who sent a message that may have reached the agent, and for an approved text everybody who wrote a version of
   * it, except the person who decided. `counted` leaves out what does not count, and `cleared` says when the last approval was delivered.
   * Whoever has the best known start is the starter, for good; below 3 that is only likely. Everybody else who counts is a sender, as long as
   * they sent something since. The earliest message comes first.
   */
  async contributors(organizationId: string, taskIds: readonly string[]) {
    const found = new Map<string, Contributor[]>();
    if (!taskIds.length) return found;
    const rows = await this.query<{ task_id: string; user_id: string; started: boolean; likely: boolean }>(`
      with asked as (
        select id, organization_id, agent_id, origin, created_at, remote_task_id, ${contextSql("remote_context_id")} as context from tasks where organization_id = ? and id in (${marks(taskIds.length)})
      ), subject as ( -- a task can have a second row, under another tenant. What belongs to one belongs to both, and the task is as old as the first
        select a.*, ${laneSql("a.agent_id", "a.context")} as lane, stored.row_ids, stored.stored_at from asked a cross join lateral (
          select array_agg(s.id) as row_ids, min(s.created_at) as stored_at from (select a.id, a.created_at union all
            select o.id, o.created_at from tasks o where o.agent_id = a.agent_id and ${contextSql("o.remote_context_id")} = a.context and o.remote_task_id = a.remote_task_id and o.id <> a.id) s) stored
      ), conversation as (
        select distinct agent_id, context, lane from subject
      ), said as materialized ( -- 3 to 5, asked once for each conversation, because a great many tasks can share one
        -- 3, and 4
        select k.agent_id, k.context, c.id as command_id, case when o.kind = 'task' then o.id end as task_id
        from conversation k join tasks o on o.agent_id = k.agent_id and ${contextSql("o.remote_context_id")} = k.context join task_commands c on c.task_id = o.id
        union all -- 4, stored by the previous release: the command does not say what answered it, but the ledger of the answer names the command
        select k.agent_id, k.context, c.id, null
        from conversation k join tasks o on o.agent_id = k.agent_id and ${contextSql("o.remote_context_id")} = k.context and o.kind = 'message' join task_events e on e.task_id = o.id and e.source = 'command_response'
          join task_commands c on c.id = e.request_id::uuid and c.task_id is null
        union all -- 5
        select k.agent_id, k.context, c.id, null
        from conversation k join outbox_messages q on q.topic = ${LANE_TOPIC} and q.ordering_key = k.lane join task_commands c on c.id = q.aggregate_id and c.task_id is null and c.status <> 'succeeded'
      ), message as (
        -- 1
        select t.id as task_id, c.id as command_id, true as certain, case when ${BEFORE} then 4 else 0 end as start
        from subject t join task_commands c on c.task_id = any(t.row_ids)
        union all -- 2, where o is what the message named and what answered it
        select t.id, c.id, o.here or not o.other, case when not (${BEFORE}) then 0 when o.here then 4 when o.other then 1 when o.direct then 2 else 3 end
        from subject t cross join lateral (select remote_message_id from message_projections where task_id = any(t.row_ids) and (content_json->>'role' = 'user' or content_json->>'alsoUser' = 'true') offset 0) m -- one task at a time, or PostgreSQL may read every message
          cross join lateral (select * from task_commands where agent_id = t.agent_id and message_id = m.remote_message_id offset 0) c -- and one message, or it may read every command
          cross join lateral (select coalesce(bool_or(o.id = any(t.row_ids)), false) as here, coalesce(bool_or(o.kind = 'task'), false) as other, coalesce(bool_or(o.kind <> 'task'), false) as direct,
            coalesce(bool_or(${contextSql("o.remote_context_id")} <> t.context), false) as elsewhere from tasks o where o.id in (c.task_id, (c.result_json->>'localId')::uuid)) o
        -- Senders choose the message ID. With the ID of a message that is known to be from here, or from another conversation, it is another message.
        where not exists (select 1 from task_commands own where own.agent_id = t.agent_id and own.message_id = m.remote_message_id and own.task_id = any(t.row_ids) and ${sentSql("own")})
          and (o.here or not o.elsewhere and not (c.task_id is null and ${NAMED_ELSEWHERE}))
        union all -- 3 to 5
        select t.id, s.command_id, s.task_id is null, 0
        from subject t join said s on s.agent_id = t.agent_id and s.context = t.context and (s.task_id is null or s.task_id <> all(t.row_ids))
        union all -- 6. The 30 days are for the index: a message can wait in the queue before it is sent, but not that long
        select t.id, c.id, false, 1
        from subject t join task_commands c on c.organization_id = t.organization_id and c.agent_id = t.agent_id and c.task_id is null and c.status in ('dispatching', 'uncertain')
          and c.created_at between t.stored_at - interval '30 days' and t.stored_at and ${SENT_AT} >= t.stored_at - interval '1 day' and ${BEFORE}
        where t.origin = 'discovered' and not ${NAMED_ELSEWHERE}
      ), caused as (
        select m.task_id, ${SENDER} as user_id, ${SENT_AT} as sent_at, m.certain, m.start
        from message m join task_commands c on c.id = m.command_id where ${TYPED} and ${sentSql("c")}
        union all -- a text that was approved for this task, or that this task answered
        select m.task_id, v.author_user_id, d.created_at, m.certain, m.start
        from message m join task_commands c on c.id = m.command_id join decision_executions x on x.command_id = c.id join decisions d on d.id = x.decision_id
          join decision_revisions v on v.request_id = d.request_id and v.author_type = 'user' and v.author_user_id <> d.reviewer_user_id
        where m.certain and ${sentSql("c")}
      ), counted as (
        select task_id, user_id, sent_at, start > 0 and start >= known as started, start < 3 as likely
        from (select *, coalesce(max(start) filter (where certain) over (partition by task_id), 0) as known from caused where user_id is not null) s where certain or known = 0
      ), cleared as ( -- up to the last approval that the agent got
        select t.id as task_id, max(d.created_at) as since from subject t join decision_requests r on r.task_id = t.id join decisions d on d.request_id = r.id
          join decision_executions x on x.decision_id = d.id join task_commands c on c.id = x.command_id and ${DELIVERED} group by t.id
      )
      select s.task_id, s.user_id, bool_or(s.started) as started, bool_or(s.started and s.likely) as likely from counted s left join cleared on cleared.task_id = s.task_id
      where s.started or cleared.since is null or s.sent_at >= cleared.since
      group by s.task_id, s.user_id order by s.task_id, min(s.sent_at), s.user_id`, [organizationId, ...taskIds]);
    for (const row of rows) found.set(row.task_id, [...found.get(row.task_id) ?? [], { userId: row.user_id, started: row.started, ...(row.likely ? { likely: true } : {}) }]);
    return found;
  }

  async unconfirmed(organizationId: string, agentId: string, { taskId, contextId, referenceTaskIds }: SendTarget, userId: string) {
    const named = [taskId ?? "", ...referenceTaskIds];
    return (await this.lost(`select '' as key, ?::uuid as agent_id, ${contextSql("?")} as context, null::uuid as task_id
      union select '', t.agent_id, ${contextSql("t.remote_context_id")}, t.id from tasks t where t.organization_id = ? and t.agent_id = ? and t.remote_task_id in (${marks(named.length)})`,
    [agentId, contextId ?? "", organizationId, agentId, ...named], userId)).get("");
  }

  async unconfirmedTasks(organizationId: string, taskIds: readonly string[], userId: string) {
    return taskIds.length ? this.lost(`select t.id::text as key, t.agent_id, ${contextSql("t.remote_context_id")} as context, t.id as task_id
      from tasks t where t.organization_id = ? and t.id in (${marks(taskIds.length)})`, [organizationId, ...taskIds], userId) : new Map<string, LostAnswer>();
  }

  /**
   * The keys in `scope` where an answer of the agent to this person was lost, and nothing was learned since. A `place` is a conversation, or a
   * task that has none.
   *
   * `lost` finds the messages of this person whose answer was lost. They are in a place when they named
   * - 1 the task itself,
   * - 2 a task of the conversation, whenever that became known,
   * - 3 only the conversation. Then the queue alone says which.
   *
   * `unclear` keeps those about which nothing was learned. What they asked for is known again
   * - a if the message named a task: once that one is finished, or a read of it that began after the loss taught something;
   * - b if it named only the conversation, so that it may have started a task, by something there:
   *   - 1 a task that was stored after the message was sent, unless it is older, as far as the agent says. If it says nothing, a task that
   *     this person tracked does not count, because they may have picked it;
   *   - 2 a task that shows the message, unless it was finished before the message was sent, by the time it was stored here or the agent's own;
   *   - 3 a message of somebody else that was accepted later and answered.
   *
   * The agent's own time may be in whole seconds. `read_again`: each of these messages named a task that is still read.
   */
  private async lost(scope: string, args: unknown[], userId: string) {
    const rows = await this.query<{ key: string; read_again: boolean }>(`
      with scope as (
        select s.*, coalesce(${laneSql("s.agent_id", "s.context")}, s.task_id::text) as place from (${scope}) s
      ), lost as (
        select p.place, p.agent_id, p.context, c.task_id, c.message_id, c.created_at, c.updated_at, coalesce(c.dispatched_at, c.updated_at) as sent_at
        from (select distinct place, agent_id, context, case when context is null then task_id end as task_id from scope) p cross join lateral (
          select c.id from task_commands c where c.task_id = p.task_id -- 1
          union all select c.id from tasks n join task_commands c on c.task_id = n.id where n.agent_id = p.agent_id and ${contextSql("n.remote_context_id")} = p.context -- 2
          union all select c.id from outbox_messages q join task_commands c on c.id = q.aggregate_id and c.task_id is null where q.topic = ${LANE_TOPIC} and q.ordering_key = p.place -- 3
        ) m join task_commands c on c.id = m.id
        where c.status = 'uncertain' and ${TYPED} and ${SENDER} = ?
      ), unclear as materialized ( -- asked once for each place, because a great many tasks can share one
        select l.place, bool_and(exists (select 1 from tasks t join sync_cursors y on ${CURSOR} where t.id = l.task_id and y.status <> 'stopped')) as read_again
        from lost l where case when l.task_id is not null then not exists ( -- a
            select 1 from tasks t where t.id = l.task_id and (t.terminal_at is not null or t.state in ${TERMINAL_STATES_SQL} or exists (select 1 from sync_cursors y where ${CURSOR} and y.last_synced_at > l.updated_at)))
          else not exists ( -- b
            select 1 from tasks t where t.agent_id = l.agent_id and ${contextSql("t.remote_context_id")} = l.context and (
              t.kind = 'task' and t.created_at > l.sent_at and case when t.remote_updated_at is null then t.tracked_by_user_id is distinct from ? else t.remote_updated_at >= date_trunc('second', l.sent_at) end -- 1
              or (t.terminal_at is null or t.terminal_at > l.sent_at and coalesce(t.remote_updated_at >= date_trunc('second', l.sent_at), true)) -- 2
                and exists (select 1 from message_projections m where m.task_id = t.id and m.remote_message_id = l.message_id and m.content_json->>'role' = 'user')
              or exists (select 1 from task_commands o where o.task_id = t.id and o.action = 'send' and o.status = 'succeeded' and o.created_at > l.created_at and o.actor_user_id <> ?))) end -- 3
        group by l.place
      )
      select s.key, bool_and(u.read_again) as read_again from scope s join unclear u on u.place = s.place group by s.key`, [...args, userId, userId, userId]);
    return new Map(rows.map((row): [string, LostAnswer] => [row.key, { readAgain: row.read_again }]));
  }

  async sender(commandId: string) {
    const rows = await this.query<{ user_id: string | null }>(`select ${SENDER} as user_id from task_commands c where c.id = ?`, [commandId]);
    return rows[0]?.user_id ?? null;
  }

  async delivery(commandId: string): Promise<Delivery | undefined> {
    const [row] = await this.query<{ request_id: string; reviewer_membership_id: string; editor: string | null }>(`select d.request_id, d.reviewer_membership_id, case when d.outcome = 'edit' then d.reviewer_user_id end as editor
      from decision_executions x join decisions d on d.id = x.decision_id where x.command_id = ?`, [commandId]);
    return row && { requestId: row.request_id, reviewerMembershipId: row.reviewer_membership_id, editorUserId: row.editor };
  }

  async approvedQuestion(commandId: string): Promise<ApprovedQuestion | undefined> {
    const [row] = await this.query<{ task_id: string; asked_at: string | Date; shown: string | null }>(`select r.task_id, case when r.requester_user_id is null then r.created_at else w.created_at end as asked_at,
        case when r.requester_user_id is not null and d.outcome = 'edit' then d.policy_json->>'question' end as shown
      from decision_executions x join decisions d on d.id = x.decision_id join decision_requests r on r.id = d.request_id join decision_revisions v on v.id = d.revision_id
        join decision_revisions w on w.request_id = v.request_id and w.number = v.number - case when d.outcome = 'edit' then 1 else 0 end where x.command_id = ?`, [commandId]);
    return row && { taskId: row.task_id, askedAt: new Date(row.asked_at), ...(row.shown ? { shown: row.shown } : {}) };
  }
}
