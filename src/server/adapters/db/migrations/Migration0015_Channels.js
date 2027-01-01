import { Migration } from "@mikro-orm/migrations";

// Chat and email channels: one settings row per kind, the links of people to outside accounts, and one row per message to one person.
// Also who is told first about an agent's approvals, how much of them may leave Taskbay, and each person's quiet hours and last sign-in.
export class Migration0015_Channels extends Migration {
  name = "Migration0015_Channels";

  async up() {
    this.addSql(`create table "channels" ("id" uuid not null, "organization_id" uuid not null, "kind" varchar(16) not null, "state" varchar(16) not null,
      "config_json" jsonb not null, "secret_ciphertext" text null, "secret_key_id" varchar(64) null, "problem" varchar(64) null, "heard_at" timestamptz null,
      "checked_at" timestamptz null, "check_at" timestamptz null, "failures" int not null default 0, "post_after" timestamptz null, "update_after" timestamptz null, "early_after" timestamptz null,
      "listener_owner" varchar(255) null, "listener_until" timestamptz null, "listening_since" timestamptz null,
      "state_since" timestamptz not null, "created_at" timestamptz not null, "updated_at" timestamptz not null, "version" int not null default 1, primary key ("id"));`);
    this.addSql(`alter table "channels" add constraint "uq_channels_org_kind" unique ("organization_id", "kind");`);
    this.addSql(`create table "channel_accounts" ("id" uuid not null, "organization_id" uuid not null, "channel_id" uuid not null, "membership_id" uuid not null,
      "state" varchar(16) not null, "external_id" varchar(320) null, "label" varchar(200) null, "address_json" jsonb null, "notify" varchar(16) not null,
      "problem" varchar(64) null, "pending_json" jsonb null, "code_sent_at" timestamptz null, "code_attempts" int not null default 0,
      "created_at" timestamptz not null, "updated_at" timestamptz not null, primary key ("id"),
      constraint "ck_channel_accounts_proven" check ((state = 'linked') = (external_id is not null)));`);
    this.addSql(`create unique index "uq_channel_accounts_member" on "channel_accounts" ("channel_id", "membership_id", "state") where state <> 'ended';`);
    this.addSql(`alter table "channel_accounts" add constraint "uq_channel_accounts_external" unique ("channel_id", "external_id");`);
    this.addSql(`create index "idx_channel_accounts_member" on "channel_accounts" ("membership_id");`);
    this.addSql(`create table "channel_deliveries" ("id" uuid not null, "organization_id" uuid not null, "channel_id" uuid not null, "account_id" uuid not null,
      "kind" varchar(16) not null, "notification_id" uuid null, "request_id" uuid null, "revision" int null, "click_key" uuid not null,
      "status" varchar(16) not null, "priority" int not null, "wanted" int not null default 1, "shown" varchar(64) null, "messages_json" jsonb not null,
      "reply" varchar(32) null, "available_at" timestamptz not null, "give_up_at" timestamptz not null, "attempts" int not null default 0,
      "lease_owner" varchar(255) null, "lease_until" timestamptz null, "error_code" varchar(64) null, "sent_at" timestamptz null, "created_at" timestamptz not null,
      "updated_at" timestamptz not null, primary key ("id"),
      constraint "ck_channel_deliveries_kind" check ((kind = 'card' and request_id is not null and revision is not null and notification_id is null)
      or (kind = 'notice' and notification_id is not null and request_id is null) or (kind = 'code' and notification_id is null and request_id is null)));`);
    this.addSql(`alter table "channel_deliveries" add constraint "uq_channel_deliveries_card" unique ("account_id", "request_id", "revision");`);
    this.addSql(`alter table "channel_deliveries" add constraint "uq_channel_deliveries_notice" unique ("notification_id", "account_id");`);
    this.addSql(`alter table "channel_deliveries" add constraint "uq_channel_deliveries_click_key" unique ("click_key");`);
    this.addSql(`create index "idx_channel_deliveries_ready" on "channel_deliveries" ("channel_id", "status", "priority", "available_at");`);
    this.addSql(`create index "idx_channel_deliveries_request" on "channel_deliveries" ("request_id");`);
    this.addSql(`create index "idx_channel_deliveries_age" on "channel_deliveries" ("status", "updated_at");`);
    this.addSql(`alter table "channels" add constraint "channels_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id");`);
    this.addSql(`alter table "channel_accounts" add constraint "channel_accounts_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id");`);
    this.addSql(`alter table "channel_accounts" add constraint "channel_accounts_channel_id_foreign" foreign key ("channel_id") references "channels" ("id");`);
    this.addSql(`alter table "channel_accounts" add constraint "channel_accounts_membership_id_foreign" foreign key ("membership_id") references "memberships" ("id");`);
    this.addSql(`alter table "channel_deliveries" add constraint "channel_deliveries_organization_id_foreign" foreign key ("organization_id") references "organizations" ("id");`);
    this.addSql(`alter table "channel_deliveries" add constraint "channel_deliveries_channel_id_foreign" foreign key ("channel_id") references "channels" ("id");`);
    this.addSql(`alter table "channel_deliveries" add constraint "channel_deliveries_account_id_foreign" foreign key ("account_id") references "channel_accounts" ("id");`);
    this.addSql(`alter table "channel_deliveries" add constraint "channel_deliveries_notification_id_foreign" foreign key ("notification_id") references "notifications" ("id") on delete no action;`);
    this.addSql(`alter table "agents" add "approval_team_id" uuid null, add "share_action" varchar(16) not null default 'never';`);
    this.addSql(`alter table "agents" add constraint "agents_approval_team_id_foreign" foreign key ("approval_team_id") references "teams" ("id") on delete no action;`);
    this.addSql(`alter table "memberships" add "quiet_hours_json" jsonb null, add "signed_in_at" timestamptz null;`);
    // Whoever is signed in during the upgrade did sign in. Without this their first card would say that they had not for two weeks.
    this.addSql(`update "memberships" m set "signed_in_at" = s."at" from (select "membership_id", max("created_at") as "at" from "user_sessions" group by "membership_id") s where s."membership_id" = m."id";`);
  }

  async down() {
    this.addSql(`delete from "outbox_messages" where "topic" = 'channel.inbound';`);
    this.addSql(`alter table "memberships" drop column "quiet_hours_json", drop column "signed_in_at";`);
    this.addSql(`alter table "agents" drop constraint "agents_approval_team_id_foreign";`);
    this.addSql(`alter table "agents" drop column "approval_team_id", drop column "share_action";`);
    this.addSql(`drop table "channel_deliveries";`);
    this.addSql(`drop table "channel_accounts";`);
    this.addSql(`drop table "channels";`);
  }
}
