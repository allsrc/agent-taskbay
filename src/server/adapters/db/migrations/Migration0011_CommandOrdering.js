import { Migration } from "@mikro-orm/migrations";

// Commands are delivered concurrently; rows sharing an ordering key are delivered one at a time, oldest first.
// Nullable, so an instance on the previous release keeps working against this schema.
export class Migration0011_CommandOrdering extends Migration {
  name = "Migration0011_CommandOrdering";

  async up() {
    this.addSql(`alter table "outbox_messages" add "ordering_key" varchar(320) null;`);
    this.addSql(`create index "idx_outbox_messages_ordering" on "outbox_messages" ("topic", "ordering_key", "status");`);
  }

  async down() {
    this.addSql(`drop index "idx_outbox_messages_ordering";`);
    this.addSql(`alter table "outbox_messages" drop column "ordering_key";`);
  }
}
