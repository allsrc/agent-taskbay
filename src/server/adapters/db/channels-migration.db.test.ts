import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signInTooOld } from "../../domain/channel-model";
import type { DatabaseConfig } from "./config";
import { createDatabaseOrm } from "./orm";
import { createPersistenceRepositories } from "./repositories";

const BEFORE = "Migration0014_CommandAuthorship";
const HOUR = 3_600_000;

/** Rows written by the previous release, brought forward, back and forward again. */
async function verifyUpgrade(config: DatabaseConfig) {
  const orm = await createDatabaseOrm(config);
  const sql = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) => orm.em.getConnection().execute(text, args) as unknown as Promise<T[]>;
  try {
    if ((await orm.migrator.getExecuted()).length) await orm.migrator.down({ to: 0 });
    await orm.migrator.up({ to: BEFORE });
    const now = Date.now(), ago = (hours: number) => new Date(now - hours * HOUR);
    const [org, agent, working, late, away] = Array.from({ length: 5 }, () => randomUUID());
    await sql("insert into organizations (id, slug, name, created_at, updated_at) values (?, 'org', 'Org', now(), now())", [org]);
    await sql("insert into agents (id, organization_id, card_url, source, enabled, created_at, updated_at) values (?, ?, 'https://a.example.test/card', 'managed', true, now(), now())", [agent, org]);
    for (const member of [working, late, away]) {
      await sql("insert into users (id, display_name, enabled, created_at) values (?, 'Person', true, now())", [member]);
      await sql("insert into memberships (id, organization_id, user_id, role, enabled) values (?, ?, ?, 'operator', true)", [member, org, member]);
    }
    const session = (member: string, hours: number, lasts: number) => sql("insert into user_sessions (token_hash, membership_id, expires_at, created_at) values (?, ?, ?, ?)", [randomUUID(), member, new Date(ago(hours).getTime() + lasts * HOUR), ago(hours)]);
    // Two browsers, and somebody whose session ran out and was not removed yet.
    await session(working, 30, 8); await session(working, 2, 8); await session(working, 5, 8); await session(late, 20, 8);

    const signedIn = async () => new Map((await sql<{ id: string; at: string | null }>("select id, signed_in_at as at from memberships")).map(({ id, at }) => [id, at === null ? null : new Date(at)]));
    const upgraded = async () => {
      const at = await signedIn();
      expect([at.get(working), at.get(late), at.get(away)]).toEqual([ago(2), ago(20), null]);
      // So nobody who works there is told that they had not signed in for two weeks.
      expect([working, late, away].map((member) => signInTooOld(at.get(member)!, new Date(now)))).toEqual([false, false, true]);
      // Nothing about an agent leaves Taskbay until an administrator says so.
      expect(await createPersistenceRepositories(orm.em.fork()).agents.findById(org, agent)).toMatchObject({ shareAction: "never", approvalTeamId: null });
      expect(await orm.migrator.checkSchema()).toBe(false);
    };
    await orm.migrator.up();
    await upgraded();

    const queue = (topic: string) => sql(`insert into outbox_messages (id, organization_id, topic, aggregate_type, aggregate_id, payload_json, available_at, attempts, status, created_at)
      values (?, ?, ?, 'x', ?, '{}', now(), 0, 'pending', now())`, [randomUUID(), org, topic, org]);
    await queue("channel.inbound"); await queue("notification.event");
    await orm.migrator.down({ to: BEFORE });
    expect(await sql("select topic from outbox_messages"), "nobody is left who understands a saved press").toEqual([{ topic: "notification.event" }]);
    await orm.migrator.up();
    await upgraded();
  } finally { await orm.close(true); }
}

describe("upgrading to the channels", () => {
  it("knows who signed in, shares nothing, and goes back and forward on PGlite", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-taskbay-channels-"));
    try { await verifyUpgrade({ profile: "pglite", dataDir: join(directory, "db") }); } finally { await rm(directory, { recursive: true, force: true }); }
  });
  const url = process.env.A2A_TEST_POSTGRES_URL;
  it.skipIf(!url)("does the same on PostgreSQL", () => verifyUpgrade({ profile: "postgresql", url: url! }));
});
