import type { EntityManager } from "@mikro-orm/core";
import type { MessageAuthor, TaskPeople } from "../../application/ports/task-people";

/** A send with one of these may have reached the agent. */
const SENT = "('dispatching', 'succeeded', 'uncertain')";

export class DatabaseTaskPeople implements TaskPeople {
  constructor(private readonly em: EntityManager) {}

  private query<Row>(sql: string, args: unknown[]) {
    return this.em.getConnection().execute(sql, args, "all", this.em.getTransactionContext()) as unknown as Promise<Row[]>;
  }

  /**
   * A shown message belongs to the command that sent its ID to the same agent. Senders choose the ID, so a command whose message ended in
   * another conversation is another message. A task keeps the first text it stored under an ID, so the first command it answered counts.
   */
  async authors(organizationId: string, messages: ReadonlyArray<{ taskId: string; messageId: string }>) {
    if (!messages.length) return [];
    const rows = await this.query<{ task_id: string; message_id: string; user_id: string | null; approval_id: string | null }>(`
      select distinct on (m.task_id, m.message_id) m.task_id, m.message_id, d.request_id as approval_id,
        coalesce(d.reviewer_user_id, c.actor_user_id, a.actor_user_id) as user_id -- the audit fact covers rows the previous release wrote
      from jsonb_to_recordset(?::jsonb) as m(task_id uuid, message_id text)
        join tasks t on t.id = m.task_id and t.organization_id = ?
        join task_commands c on c.agent_id = t.agent_id and c.message_id = m.message_id and c.organization_id = t.organization_id
          and c.action = 'send' and c.status in ${SENT}
        left join tasks o on o.id = coalesce((c.result_json->>'localId')::uuid, c.task_id)
        left join decision_executions x on x.command_id = c.id
        left join decisions d on d.id = x.decision_id
        left join security_audit_events a on a.event_key = 'command:' || c.id::text
      where c.task_id = t.id or o.id = t.id or (nullif(o.remote_context_id, '') <> nullif(t.remote_context_id, '')) is not true
      order by m.task_id, m.message_id, coalesce((c.result_json->>'localId')::uuid = t.id, false) desc, coalesce(c.task_id = t.id, false) desc, c.created_at, c.id`,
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
