import { Migration } from "@mikro-orm/migrations";

// The projector's working state, saved so that a new event is applied without replaying the whole ledger.
// Existing tasks have no state; their next event replays the ledger once and saves it. Nullable columns and a new
// table only, so an instance on the previous release keeps working: it replaces the projection rows, which clears the state.
export class Migration0011_ProjectionState extends Migration {
  name = "Migration0011_ProjectionState";

  async up() {
    this.addSql(`alter table "task_projections" add "state_json" jsonb null;`);
    this.addSql(`alter table "message_projections" add "clock" double precision null;`);
    this.addSql(`create table "projection_marks" ("task_id" uuid not null, "projection_version" int not null, "kind" varchar(16) not null, "digest" varchar(64) not null, "organization_id" uuid not null, "value_json" jsonb not null, primary key ("task_id", "projection_version", "kind", "digest"));`);
    this.addSql(`alter table "projection_marks" add constraint "projection_marks_task_id_foreign" foreign key ("task_id") references "tasks" ("id");`);
    this.addSql(`alter table "projection_marks" add constraint "projection_marks_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id");`);
  }

  async down() {
    this.addSql(`drop table if exists "projection_marks" cascade;`);
    this.addSql(`alter table "message_projections" drop column "clock";`);
    this.addSql(`alter table "task_projections" drop column "state_json";`);
  }
}
