import type { EntityManager } from "@mikro-orm/core";
import { currentAuditAction } from "../../../shared/audit-actions";
import type { AuditGroup, AuditQuery, AuditRepository, AuditRow } from "../../application/ports/audit";

const OWNERSHIP_ACTIONS = ["task.claimed", "task.released", "task.assigned", "task.due_set", "task.due_cleared", "task.escalated", "task.note_added"];
const COMMAND_ACTIONS = ["task.send.accepted", "task.send.held", "task.cancel.accepted", "task.cancel.related"];
/** The ones whose target is a command. */
const COMMAND_FACTS = COMMAND_ACTIONS.filter((action) => action !== "task.cancel.related");
const quoted = (values: string[]) => values.map((value) => `'${value}'`).join(", ");

interface Source {
  /** Starts the key of its entries. */
  name: string;
  /** Where its rows are found, with the columns an entry is chosen by. */
  from: string; id: string; at: string; kind: string; actor: string; where?: string;
  /** Holds for the rows of the task `:task`. */
  task: string;
  /** The rest of an entry, for one row whose ID is `p.id`. */
  entry: string;
}
const COMMAND_OF = `case when a.action in (${quoted(COMMAND_FACTS)}) then a.target_id::uuid end`;
/** The task that facts of older releases name only in their target. */
const TASK_OF = "case when a.action = 'task.discovery.tracked' then a.target_id::uuid when a.action = 'task.cancel.related' then (a.target_id::jsonb->>'taskId')::uuid end";

const DECISIONS: Source[] = [{
  name: "req", from: "decision_requests r", id: "r.id", at: "r.created_at", kind: "'decision.requested'", actor: "r.requester_user_id", task: "r.task_id = :task",
  entry: `select r.task_id, r.agent_id, null, r.id::text,
      jsonb_build_object('title', r.title, 'actorType', case when r.requester_user_id is null then 'agent' else 'user' end, 'summary', r.summary, 'risk', r.risk, 'expiresAt', r.expires_at, 'assignedMembershipId', r.assigned_membership_id,
        'text', v.action_json->>'text', 'digest', v.digest)
    from decision_requests r left join decision_revisions v on v.request_id = r.id and v.number = 1 where r.id = p.id`,
}, {
  name: "rev", from: "decision_revisions v join decision_requests r on r.id = v.request_id", id: "v.id", at: "v.created_at", kind: "'decision.revised'", actor: "v.author_user_id", where: "v.number > 1", task: "r.task_id = :task",
  entry: `select r.task_id, r.agent_id, null, r.id::text, jsonb_build_object('title', r.title, 'revision', v.number, 'digest', v.digest, 'text', v.action_json->>'text')
    from decision_revisions v join decision_requests r on r.id = v.request_id where v.id = p.id`,
}, {
  name: "dec", from: "decisions d join decision_requests r on r.id = d.request_id", id: "d.id", at: "d.created_at", kind: "'decision.' || d.outcome", actor: "d.reviewer_user_id", task: "r.task_id = :task",
  // Only a decision made in a chat says how the person came in: with which outside account, and which press.
  entry: `select r.task_id, r.agent_id, a.surface, r.id::text, coalesce(a.data_json, '{}'::jsonb) ||
      jsonb_build_object('title', r.title, 'decisionId', d.id, 'rationale', d.rationale, 'revision', v.number, 'digest', d.revision_digest, 'text', v.action_json->>'text',
        'reviewerMembershipId', d.reviewer_membership_id, 'delegateMembershipId', d.delegate_membership_id, 'delivery', x.status, 'observedTaskState', x.observed_task_state, 'messageId', x.message_id)
    from decisions d join decision_requests r on r.id = d.request_id join decision_revisions v on v.id = d.revision_id left join decision_executions x on x.decision_id = d.id
      left join security_audit_events a on a.event_key = 'decision:' || d.id::text and a.surface in ('slack', 'teams') where d.id = p.id`,
}, {
  name: "aud", from: "security_audit_events a join decision_requests r on r.id::text = a.target_id", id: "a.id", at: "a.created_at", kind: "a.action", actor: "a.actor_user_id", where: "a.action in ('decision.expired', 'decision.superseded')", task: "r.task_id = :task",
  entry: `select r.task_id, r.agent_id, null, r.id::text, coalesce(a.data_json, '{}'::jsonb) || jsonb_build_object('title', r.title, 'actorType', a.actor_type)
    from security_audit_events a join decision_requests r on r.id::text = a.target_id where a.id = p.id and a.action like 'decision.%'`,
}];
const OWNERSHIP: Source[] = [{
  name: "own", from: "task_assignment_events e", id: "e.id", at: "e.created_at", kind: "'task.' || e.kind", actor: "e.actor_user_id", task: "e.task_id = :task",
  entry: `select e.task_id, t.agent_id, null, e.task_id::text, jsonb_build_object('fromMembershipId', e.from_membership_id, 'toMembershipId', e.to_membership_id, 'dueAt', e.due_at)
    from task_assignment_events e join tasks t on t.id = e.task_id where e.id = p.id`,
}, {
  name: "note", from: "task_notes n", id: "n.id", at: "n.created_at", kind: "'task.note_added'", actor: "n.author_user_id", task: "n.task_id = :task",
  entry: "select n.task_id, t.agent_id, null, n.task_id::text, '{}'::jsonb from task_notes n join tasks t on t.id = n.task_id where n.id = p.id",
}];
const facts = (where: string): Source => ({
  name: "aud", from: "security_audit_events a", id: "a.id", at: "a.created_at", kind: "a.action", actor: "a.actor_user_id", where,
  task: `(a.task_id = :task or a.task_id is null and (a.target_id in (select c.id::text from task_commands c where c.task_id = :task) and a.action in (${quoted(COMMAND_FACTS)}) or ${TASK_OF} = :task))`,
  entry: `select coalesce(a.task_id, c.task_id, ${TASK_OF}),
      coalesce(a.agent_id, c.agent_id, t.agent_id, case when a.action like 'agent.%' or a.action like 'credential.%' or a.action like 'push.cleanup%'
        or a.action like 'task.discovery.mode_changed%' or a.action in ('task.discovery.found', 'task.discovery.paused') then a.target_id::uuid end),
      a.surface, case when a.action = 'task.cancel.related' then a.target_id::jsonb->>'taskId' else a.target_id end,
      jsonb_strip_nulls(case when a.action = 'task.cancel.related' then a.target_id::jsonb - 'taskId' else '{}'::jsonb end
        || case when c.id is null then '{}'::jsonb else jsonb_build_object('commandId', c.id, 'messageId', c.message_id, 'delivery', c.status, 'errorKind', c.error_kind,
             'senderUserId', coalesce(c.actor_user_id, (select s.actor_user_id from security_audit_events s where s.event_key = 'command:' || c.id::text)), 'decisionId', x.decision_id) end
        || coalesce(a.data_json, '{}'::jsonb) || jsonb_build_object('actorType', a.actor_type))
    from security_audit_events a left join task_commands c on c.id = ${COMMAND_OF} left join decision_executions x on x.command_id = c.id left join tasks t on t.id = ${TASK_OF}
    where a.id = p.id and a.action not like 'decision.%'`,
});
/** Every fact that has no row of its own among the sources above. */
const OTHER_FACTS = `a.action not like 'decision.%' and a.action not in (${quoted(OWNERSHIP_ACTIONS)})`;

/**
 * The unified, read-only timeline. Decisions, revisions, ownership history and notes come from their own immutable
 * rows (so the entry carries exactly what was decided and when); every other audit fact comes from the audit table.
 * Audit facts that those rows already represent are not repeated.
 *
 * Facts about a message are joined with its command, which knows the task that a first message started and what became of it. So commands
 * have to be kept as long as the trail. Facts of older releases name their agent or task only in `target_id`.
 */
const SOURCES: Record<AuditGroup, Source[]> = {
  all: [...DECISIONS, ...OWNERSHIP, facts(OTHER_FACTS)],
  approvals: DECISIONS,
  ownership: OWNERSHIP,
  commands: [facts(`a.action in (${quoted(COMMAND_ACTIONS)})`)],
  access: [facts(`${OTHER_FACTS} and a.action not in (${quoted(COMMAND_ACTIONS)})`)],
};

export const encodeCursor = (row: Pick<AuditRow, "at" | "key">) => Buffer.from(JSON.stringify([row.at.toISOString(), row.key])).toString("base64url");
export function decodeCursor(cursor: string): [Date, string] | undefined {
  try {
    const [at, key] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as [string, string];
    const date = new Date(at);
    return typeof key === "string" && key.length < 200 && !Number.isNaN(date.getTime()) ? [date, key] : undefined;
  } catch { return undefined; }
}

export class MikroOrmAuditRepository implements AuditRepository {
  constructor(private readonly em: EntityManager) {}

  async page(organizationId: string, query: AuditQuery) {
    const params: Record<string, unknown> = { org: organizationId, task: query.taskId, actor: query.actorUserId, since: query.since, until: query.until };
    if (query.cursor) {
      const decoded = decodeCursor(query.cursor);
      if (!decoded) throw Object.assign(new Error("Invalid cursor."), { status: 400 });
      [params.cursorAt, params.cursorKey] = decoded;
    }
    const sources = SOURCES[query.group ?? "all"];
    // Each source gives its newest entries, so the time index can serve it. Only the entries of the page are then read in full.
    const newest = sources.map(({ name, from, id, at, kind, actor, where, task }) => {
      const key = `'${name}:' || ${id}`;
      const conditions = [`${from.split(" ")[1]}.organization_id = :org`, where, query.taskId && task, query.actorUserId && `${actor} = :actor`, query.since && `${at} >= :since`,
        query.until && `${at} <= :until`, query.cursor && `${at} <= :cursorAt and (${at} < :cursorAt or ${key} < :cursorKey)`].filter(Boolean);
      return `(select ${at} as at, ${key} as key, ${id} as id, ${kind} as kind, ${actor} as actor_user_id from ${from} where ${conditions.join(" and ")} order by 1 desc, 2 desc limit :limit)`;
    });
    // Named parameters are bound by position for the driver, in order of appearance.
    const sql = `with page as materialized (select * from (${newest.join(" union all ")}) newest order by at desc, key desc limit :limit)
      select p.at, p.key, p.kind, p.actor_user_id, e.* from page p left join lateral (${sources.map(({ name, entry }) => `${entry} and p.key like '${name}:%'`).join(" union all ")}) e(task_id, agent_id, surface, subject_id, data) on true
      order by p.at desc, p.key desc`;
    params.limit = query.limit + 1;
    const ordered: unknown[] = [];
    const text = sql.replace(/(?<!:):(\w+)/g, (_match, name: string) => { ordered.push(params[name]); return "?"; });
    const rows = await this.em.getConnection().execute(text, ordered, "all", this.em.getTransactionContext()) as Array<{
      at: Date; key: string; kind: string; actor_user_id: string | null; task_id: string | null; agent_id: string | null; surface: string | null; subject_id: string | null; data: Record<string, unknown> }>;
    return rows.map((row): AuditRow => {
      const { action, data } = currentAuditAction(row.kind);
      return { key: row.key, at: new Date(row.at), kind: action ?? row.kind, actorUserId: row.actor_user_id, taskId: row.task_id, agentId: row.agent_id,
        surface: row.surface, subjectId: row.subject_id, data: { ...data, ...row.data } };
    });
  }
}
