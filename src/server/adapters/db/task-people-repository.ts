import type { EntityManager } from "@mikro-orm/core";
import { contextSql } from "./conversation-sql";
import { HELD_KINDS } from "../../application/ports/command-dispatch";
import type { MessageAuthor, TaskPeople } from "../../application/ports/task-people";

/**
 * A message that may have reached the agent. One that the agent refused counts: it may have kept the text all the same. One that Taskbay
 * held back never left.
 */
const SENT = `(c.status in ('dispatching', 'succeeded', 'uncertain') or c.status = 'rejected' and coalesce(c.error_kind, '') not in (${HELD_KINDS.map((kind) => `'${kind}'`).join(", ")}))`;

export class DatabaseTaskPeople implements TaskPeople {
  constructor(private readonly em: EntityManager) {}

  private query<Row>(sql: string, args: unknown[]) {
    return this.em.getConnection().execute(sql, args, "all", this.em.getTransactionContext()) as unknown as Promise<Row[]>;
  }

  /**
   * A shown message belongs to the command that sent its ID to the same agent. Senders choose the ID, so a command whose message ended in
   * another conversation is another message. When several people used an ID in one conversation, nothing tells whose text is shown: Taskbay
   * keeps the first, but an agent that returns its history may put a later one in its place. Then nobody is named, and an approval is
   * named only if every one of them delivered it. Otherwise anyone could put their words under another name, or pass them off as approved.
   */
  async authors(organizationId: string, messages: ReadonlyArray<{ taskId: string; messageId: string }>) {
    if (!messages.length) return [];
    const rows = await this.query<{ task_id: string; message_id: string; user_id: string | null; approval_id: string | null }>(`
      with candidates as (
        select m.task_id, m.message_id, coalesce(d.request_id::text, '') as approval_id,
          coalesce(d.reviewer_user_id, c.actor_user_id, a.actor_user_id)::text as user_id -- the audit fact covers rows the previous release wrote
        from jsonb_to_recordset(?::jsonb) as m(task_id uuid, message_id text)
          join tasks t on t.id = m.task_id and t.organization_id = ?
          join task_commands c on c.agent_id = t.agent_id and c.message_id = m.message_id and c.organization_id = t.organization_id and c.action = 'send' and ${SENT}
          left join tasks o on o.id = coalesce((c.result_json->>'localId')::uuid, c.task_id)
          left join decision_executions x on x.command_id = c.id
          left join decisions d on d.id = x.decision_id
          left join security_audit_events a on a.event_key = 'command:' || c.id::text
        where c.task_id = t.id or o.id = t.id or (${contextSql("o.remote_context_id")} <> ${contextSql("t.remote_context_id")}) is not true
      )
      select task_id, message_id, case when count(distinct coalesce(user_id, '')) = 1 then min(user_id) end as user_id,
        case when count(distinct approval_id) = 1 then nullif(min(approval_id), '') end as approval_id
      from candidates group by task_id, message_id`,
    [JSON.stringify(messages.map(({ taskId, messageId }) => ({ task_id: taskId, message_id: messageId }))), organizationId]);
    return rows.map((row): MessageAuthor => ({ taskId: row.task_id, messageId: row.message_id, userId: row.user_id, approvalId: row.approval_id }));
  }

  async names(organizationId: string, userIds: readonly string[]) {
    if (!userIds.length) return {};
    const rows = await this.query<{ id: string; display_name: string }>(`select u.id, u.display_name from users u
      where u.id in (${userIds.map(() => "?").join(", ")}) and exists (select 1 from memberships m where m.user_id = u.id and m.organization_id = ?)`, [...userIds, organizationId]);
    return Object.fromEntries(rows.map((row) => [row.id, row.display_name]));
  }
}
