import { Migration } from "@mikro-orm/migrations";

// Who sent each command, which task it belongs to and when it was handed over, and what each audit fact is about. New nullable columns only: rows written by
// a process on the previous release leave them empty, and readers fall back to the audit fact and the message ID.
// Audit rows are append-only and are never backfilled.
export class Migration0014_CommandAuthorship extends Migration {
  name = "Migration0014_CommandAuthorship";

  async up() {
    this.addSql(`alter table "security_audit_events" add "agent_id" uuid null, add "task_id" uuid null, add "surface" varchar(32) null, add "data_json" jsonb null;`);
    this.addSql(`alter table "task_commands" add "actor_user_id" uuid null, add "task_id" uuid null, add "dispatched_at" timestamptz null;`);
    // Embedded PGlite never collects table statistics by itself, and PostgreSQL has none right after a restore. Without them the updates
    // below compare every command with every task, which takes minutes from about ten thousand tasks on.
    for (const table of ["tasks", "task_commands", "security_audit_events"]) this.addSql(`analyze "${table}";`);
    this.addSql(`update "task_commands" c set "actor_user_id" = a."actor_user_id" from "security_audit_events" a where a."event_key" = 'command:' || c."id"::text and a."actor_user_id" is not null;`);
    // An approval's delivery belongs to the task of its request, whatever became of it.
    this.addSql(`update "task_commands" c set "task_id" = r."task_id" from "decision_executions" x join "decisions" d on d."id" = x."decision_id" join "decision_requests" r on r."id" = d."request_id" where x."command_id" = c."id";`);
    // An answer that is a direct message has its own row of kind 'message'; the task that was named is not known, so it stays empty.
    this.addSql(`update "task_commands" c set "task_id" = t."id" from "tasks" t where c."task_id" is null and c."status" = 'succeeded' and t."organization_id" = c."organization_id" and t."kind" = 'task' and t."id"::text = c."result_json"->>'localId';`);
    this.addSql(`alter table "task_commands" add constraint "task_commands_actor_user_id_foreign" foreign key ("actor_user_id") references "users" ("id") on delete no action;`);
    this.addSql(`create index "idx_task_commands_task" on "task_commands" ("task_id", "created_at");`);
    this.addSql(`create index "idx_task_commands_agent_message" on "task_commands" ("agent_id", "message_id");`);
    // One conversation, however its ID is spelled: the same expression as in `conversation-sql.ts`.
    this.addSql(`create index "idx_tasks_conversation" on "tasks" ("agent_id", (nullif(translate(btrim("remote_context_id", E'\\u0001\\u0002\\u0003\\u0004\\u0005\\u0006\\u0007\\u0008\\u0009\\u000a\\u000b\\u000c\\u000d\\u000e\\u000f\\u0010\\u0011\\u0012\\u0013\\u0014\\u0015\\u0016\\u0017\\u0018\\u0019\\u001a\\u001b\\u001c\\u001d\\u001e\\u001f\\u0020\\u007b\\u007d\\u0085\\u00a0\\u1680\\u180e\\u2000\\u2001\\u2002\\u2003\\u2004\\u2005\\u2006\\u2007\\u2008\\u2009\\u200a\\u200b\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff'), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), '')));`);
  }

  async down() {
    this.addSql(`drop index "idx_tasks_conversation";`);
    this.addSql(`drop index "idx_task_commands_agent_message";`);
    this.addSql(`drop index "idx_task_commands_task";`);
    this.addSql(`alter table "task_commands" drop constraint "task_commands_actor_user_id_foreign";`);
    this.addSql(`alter table "task_commands" drop column "actor_user_id", drop column "task_id", drop column "dispatched_at";`);
    this.addSql(`alter table "security_audit_events" drop column "agent_id", drop column "task_id", drop column "surface", drop column "data_json";`);
  }
}
