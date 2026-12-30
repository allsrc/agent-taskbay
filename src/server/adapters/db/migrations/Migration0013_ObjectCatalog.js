import { Migration } from "@mikro-orm/migrations";

// Which files are stored and what uses each one, so that unused files can be deleted. New tables only: workers fill them from
// existing rows after the upgrade and delete nothing before that is finished. An instance on the previous release keeps
// working; cleanup reads the rows it wrote before deleting anything.
export class Migration0013_ObjectCatalog extends Migration {
  name = "Migration0013_ObjectCatalog";

  async up() {
    this.addSql(`create table "stored_objects" ("organization_id" uuid not null, "digest" varchar(64) not null, "status" varchar(16) not null, "updated_at" timestamptz not null, primary key ("organization_id", "digest"));`);
    this.addSql(`create index "idx_stored_objects_status" on "stored_objects" ("organization_id", "status");`);
    this.addSql(`create table "object_refs" ("organization_id" uuid not null, "digest" varchar(64) not null, "kind" varchar(32) not null, "owner_id" uuid not null, primary key ("organization_id", "digest", "kind", "owner_id"));`);
    this.addSql(`create table "object_catalogs" ("organization_id" uuid not null, "events_read_to" timestamptz null, "last_event_id" uuid null, "complete_at" timestamptz null, "next_listing_at" timestamptz not null, primary key ("organization_id"));`);
    this.addSql(`alter table "stored_objects" add constraint "stored_objects_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id");`);
    this.addSql(`alter table "object_refs" add constraint "object_refs_organization_id_digest_foreign" foreign key ("organization_id", "digest") references "stored_objects" ("organization_id", "digest") on update cascade;`);
    this.addSql(`alter table "object_catalogs" add constraint "object_catalogs_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id") on update cascade on delete cascade;`);
  }

  async down() {
    this.addSql(`drop table if exists "object_catalogs" cascade;`);
    this.addSql(`drop table if exists "object_refs" cascade;`);
    this.addSql(`drop table if exists "stored_objects" cascade;`);
  }
}
