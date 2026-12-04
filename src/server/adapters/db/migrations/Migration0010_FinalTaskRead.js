import { Migration } from "@mikro-orm/migrations";

// A finished task whose artifacts arrived as chunks is read once more; this records that the read was scheduled.
// An administrator can also mark an agent that replays old chunks when a stream is reopened.
// Nullable or defaulted, so an instance on the previous release keeps working against this schema.
export class Migration0010_FinalTaskRead extends Migration {
  name = "Migration0010_FinalTaskRead";

  async up() {
    this.addSql(`alter table "sync_cursors" add "final_read_requested_at" timestamptz null;`);
    this.addSql(`alter table "agents" add "stream_replays_chunks" boolean not null default false;`);
  }

  async down() {
    this.addSql(`alter table "sync_cursors" drop column "final_read_requested_at";`);
    this.addSql(`alter table "agents" drop column "stream_replays_chunks";`);
  }
}
