import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";

const BEFORE = "Migration0013_ObjectCatalog";
const digest = "a".repeat(64);

/** Rows written by the previous release, brought forward, back and forward again. */
async function verifyCommandAuthorship(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  const sql = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) => orm.em.getConnection().execute<T[]>(text, args);
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up({ to: BEFORE });
    const [org, agent, sender, reviewer, membership] = Array.from({ length: 5 }, () => randomUUID());
    await sql("insert into organizations (id, slug, name, created_at, updated_at) values (?, 'org', 'Org', now(), now())", [org]);
    await sql("insert into agents (id, organization_id, card_url, source, enabled, created_at, updated_at) values (?, ?, 'https://a.example.test/card', 'managed', true, now(), now())", [agent, org]);
    for (const user of [sender, reviewer]) await sql("insert into users (id, display_name, enabled, created_at) values (?, 'Person', true, now())", [user]);
    await sql("insert into memberships (id, organization_id, user_id, role, enabled) values (?, ?, ?, 'operator', true)", [membership, org, reviewer]);
    const task = async (kind: "task" | "message") => {
      const id = randomUUID();
      await sql("insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, kind, state, created_at, updated_at) values (?, ?, ?, '', ?, ?, 'TASK_STATE_WORKING', now(), now())",
        [id, org, agent, kind === "task" ? `remote-${id}` : null, kind]);
      return id;
    };
    const command = async (status: string, localId: string | null, actor?: string) => {
      const id = randomUUID();
      await sql(`insert into task_commands (id, organization_id, agent_id, tenant, action, idempotency_key, message_id, payload_digest, payload_object_key, status, result_json, created_at, updated_at)
        values (?, ?, ?, '', 'send', ?, ?, ?, 'key', ?, ?::jsonb, now(), now())`, [id, org, agent, id, `m-${id}`, digest, status, localId && JSON.stringify({ localId })]);
      if (actor) await sql(`insert into security_audit_events (id, organization_id, actor_user_id, actor_type, action, target_id, event_key, created_at)
        values (?, ?, ?, 'user', 'task.send.accepted', ?, ?, now())`, [randomUUID(), org, actor, id, `command:${id}`]);
      return id;
    };
    const [asked, other, reply] = [await task("task"), await task("task"), await task("message")];
    const answered = await command("succeeded", other, sender);
    const direct = await command("succeeded", reply, sender);
    const unknown = await command("pending", null);
    const delivery = await command("succeeded", other, reviewer);
    // An approval on `asked` whose delivery was answered by `other`.
    const [request, revision, decision] = [randomUUID(), randomUUID(), randomUUID()];
    await sql(`insert into decision_requests (id, organization_id, task_id, agent_id, tenant, kind, status, request_key, title, summary, risk, policy_json, current_revision, expires_at, created_at, updated_at)
      values (?, ?, ?, ?, '', 'send_message', 'approved', 'key', 'Title', '', 'low', '{}', 1, now(), now(), now())`, [request, org, asked, agent]);
    await sql("insert into decision_revisions (id, organization_id, request_id, number, action_json, digest, author_type, created_at) values (?, ?, ?, 1, '{}', ?, 'agent', now())", [revision, org, request, digest]);
    await sql(`insert into decisions (id, organization_id, request_id, revision_id, revision_digest, outcome, rationale, reviewer_user_id, reviewer_membership_id, idempotency_key, input_digest, policy_json, created_at)
      values (?, ?, ?, ?, ?, 'approve', '', ?, ?, 'key', ?, '{}', now())`, [decision, org, request, revision, digest, reviewer, membership, digest]);
    await sql(`insert into decision_executions (id, organization_id, decision_id, revision_id, revision_digest, command_id, message_id, status, created_at, updated_at)
      values (?, ?, ?, ?, ?, ?, 'm', 'succeeded', now(), now())`, [randomUUID(), org, decision, revision, digest, delivery]);

    // Enough history that comparing every command with every task would take far longer than the limit below.
    await sql(`insert into tasks (id, organization_id, agent_id, tenant, remote_task_id, kind, state, created_at, updated_at)
      select gen_random_uuid(), ?, ?, '', 'bulk-' || i, 'task', 'TASK_STATE_COMPLETED', now(), now() from generate_series(1, 8000) i`, [org, agent]);
    await sql(`insert into task_commands (id, organization_id, agent_id, tenant, action, idempotency_key, message_id, payload_digest, payload_object_key, status, result_json, created_at, updated_at)
      select gen_random_uuid(), organization_id, agent_id, '', 'send', remote_task_id, remote_task_id, ?, 'key', 'succeeded', jsonb_build_object('localId', id), now(), now() from tasks where remote_task_id like 'bulk-%'`, [digest]);

    const filled = async () => {
      const commands = createPersistenceRepositories(orm.em.fork()).commands;
      const author = async (id: string) => { const row = (await commands.findById(org, id))!; return { actorUserId: row.actorUserId, taskId: row.taskId }; };
      expect(await author(answered)).toEqual({ actorUserId: sender, taskId: other });
      // Answered by a plain message, so the task that was named is not known.
      expect(await author(direct)).toEqual({ actorUserId: sender, taskId: null });
      expect(await author(unknown)).toEqual({ actorUserId: null, taskId: null });
      // The delivery belongs to the task of its request, not to the task that answered.
      expect(await author(delivery)).toEqual({ actorUserId: reviewer, taskId: asked });
    };
    const auditRows = () => sql<{ id: string }>("select id from security_audit_events order by id");
    const before = await auditRows();
    const started = Date.now();
    await orm.migrator.up();
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(await sql("select count(*)::int as count from task_commands c join tasks t on t.id = c.task_id where c.message_id = t.remote_task_id")).toEqual([{ count: 8000 }]);
    await filled();
    // Nobody knows when they were handed over.
    expect(await sql("select distinct dispatched_at from task_commands")).toEqual([{ dispatched_at: null }]);
    expect(await orm.migrator.checkSchema()).toBe(false);
    // Audit rows are never backfilled, and stay append-only in their new columns too.
    expect(await sql("select distinct agent_id, task_id, surface, data_json from security_audit_events")).toEqual([{ agent_id: null, task_id: null, surface: null, data_json: null }]);
    await expect(sql("update security_audit_events set surface = 'web'")).rejects.toThrow("append-only");
    await expect(sql("delete from security_audit_events")).rejects.toThrow("append-only");

    // Later code links a command to its task, and an ordinary update leaves the link alone.
    const commands = createPersistenceRepositories(orm.em.fork()).commands;
    const change = { status: "pending" as const, resultJson: null, lastError: null, updatedAt: new Date() };
    await commands.update(org, unknown, { ...change, taskId: asked });
    await commands.update(org, unknown, change);
    expect((await createPersistenceRepositories(orm.em.fork()).commands.findById(org, unknown))?.taskId).toBe(asked);

    await orm.migrator.down({ to: BEFORE });
    expect(await auditRows()).toEqual(before);
    expect(await sql("select column_name from information_schema.columns where table_schema = current_schema() and table_name = 'task_commands' and column_name in ('actor_user_id', 'task_id', 'dispatched_at')")).toEqual([]);
    await orm.migrator.up();
    await filled();
    expect(await orm.migrator.getPending()).toEqual([]);
  } finally {
    await orm.close(true);
  }
}

describe("command authorship migration", () => {
  it("fills authors and tasks from what the previous release stored, on PGlite", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "agent-taskbay-authorship-"));
    try { await verifyCommandAuthorship({ profile: "pglite", dataDir }); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  const url = process.env.A2A_TEST_POSTGRES_URL;
  it.skipIf(!url)("fills authors and tasks from what the previous release stored, on PostgreSQL", () => verifyCommandAuthorship({ profile: "postgresql", url: url! }));
});
