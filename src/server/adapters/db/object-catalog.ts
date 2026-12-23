import type { EntityManager } from "@mikro-orm/core";
import type { EntityManager as SqlEntityManager } from "@mikro-orm/sql";
import type { ArtifactStore } from "../../application/ports/artifact-store";
import type { ObjectCatalog, ObjectCatalogMaintenance, ObjectClaim } from "../../application/ports/object-catalog";

const BACKFILL_BATCH = 500;
const marks = (values: readonly unknown[]) => values.map(() => "?").join(", ");

/*
 * How cleanup and writers stay out of each other's way. A file is `live`, `deleting` or `deleted`; a missing row means it was
 * never recorded. Inserting a use takes a key-share lock on the file's row through the foreign key, and cleanup takes the
 * conflicting `for update` lock before it looks for uses. So either cleanup sees the use, or the writer sees that the file is
 * no longer `live` and stores it again. The state is kept for a day after the deletion for writers that uploaded before it.
 */

export class MikroOrmObjectCatalog implements ObjectCatalog {
  constructor(private readonly entityManager: EntityManager) {}

  async claim(organizationId: string, claims: ObjectClaim[], store: ArtifactStore) {
    const sql = this.entityManager as SqlEntityManager;
    // One order for everyone, so that two writers sharing files cannot wait for each other.
    for (const { digest, bytes, use, ownerId } of claims.toSorted((a, b) => a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0)) {
      await sql.execute("insert into stored_objects (organization_id, digest, status, updated_at) values (?, ?, 'live', now()) on conflict do nothing", [organizationId, digest]);
      await sql.execute("insert into object_refs (organization_id, digest, kind, owner_id) values (?, ?, ?, ?) on conflict do nothing", [organizationId, digest, use, ownerId]);
      const revived = await sql.execute<unknown[]>("update stored_objects set status = 'live', updated_at = now() where organization_id = ? and digest = ? and status <> 'live' returning digest", [organizationId, digest]);
      if (revived.length) await store.put(organizationId, bytes);
    }
  }
}

export class MikroOrmObjectCatalogMaintenance implements ObjectCatalogMaintenance {
  constructor(private readonly run: <T>(work: (sql: SqlEntityManager) => Promise<T>) => Promise<T>) {}

  organizations() {
    return this.run(async (sql) => (await sql.execute<Array<{ id: string }>>("select id from organizations order by id")).map((row) => row.id));
  }

  complete(organizationId: string) {
    return this.run(async (sql) => (await sql.execute<unknown[]>("select 1 from object_catalogs where organization_id = ? and complete_at is not null", [organizationId])).length > 0);
  }

  rewind(organizationId: string) {
    return this.run(async (sql) => {
      await sql.execute("update object_catalogs set events_read_to = least(events_read_to, complete_at) - interval '1 day', last_event_id = null where organization_id = ?", [organizationId]);
    });
  }

  backfill(organizationId: string, startedAt: Date) {
    return this.run(async (sql) => {
      await sql.execute("insert into object_catalogs (organization_id, next_listing_at) values (?, ?) on conflict do nothing", [organizationId, startedAt]);
      // Read as text, because a JavaScript date would drop the microseconds. A plain bound lets the index find the batch.
      const [position] = await sql.execute<Array<{ at: string | null; id: string | null }>>("select events_read_to::text as at, last_event_id as id from object_catalogs where organization_id = ? for update", [organizationId]);
      const from = position.at === null ? [] : [position.at, position.at, position.id ?? "00000000-0000-0000-0000-000000000000"];
      // A binary part is stored with a link to the file, and an event that had one also names its original. Reading the
      // links as well as `artifact_access` covers tasks that are older than that table.
      const [last] = await sql.execute<Array<{ id: string; size: number }>>(`
        with batch as materialized (
          select id, task_id, received_at, payload_json from task_events
          where organization_id = ? ${from.length ? "and received_at >= ?::timestamptz and (received_at, id) > (?::timestamptz, ?::uuid)" : ""}
          order by received_at, id limit ${BACKFILL_BATCH}),
        used as (
          select task_id as owner_id, 'original_event' as kind, split_part(payload_json->>'originalEventObjectKey', '/', 2) as digest
            from batch where payload_json->>'originalEventObjectKey' is not null
          union
          select task_id, 'artifact', link[1] from batch, regexp_matches(payload_json::text, '/api/artifacts/([0-9a-f]{64})', 'g') as link
            where payload_json::text like '%/api/artifacts/%'),
        objects as (insert into stored_objects (organization_id, digest, status, updated_at)
          select distinct ?::uuid, digest, 'live', now() from used order by digest on conflict do nothing),
        refs as (insert into object_refs (organization_id, digest, kind, owner_id) select ?::uuid, digest, kind, owner_id from used on conflict do nothing)
        select id, count(*) over ()::int as size from batch order by received_at desc, id desc limit 1`, [organizationId, ...from, organizationId, organizationId]);
      if (last) await sql.execute("update object_catalogs set events_read_to = (select received_at from task_events where id = ?), last_event_id = ? where organization_id = ?", [last.id, last.id, organizationId]);
      if (last?.size === BACKFILL_BATCH) return false;
      const add = async (kind: string, used: string) => {
        await sql.execute(`insert into stored_objects (organization_id, digest, status, updated_at) select distinct ?::uuid, digest, 'live', now() from (${used}) used order by digest on conflict do nothing`, [organizationId, organizationId]);
        await sql.execute(`insert into object_refs (organization_id, digest, kind, owner_id) select ?::uuid, digest, ?, owner_id from (${used}) used on conflict do nothing`, [organizationId, kind, organizationId]);
      };
      await add("command_payload", `select split_part(c.payload_object_key, '/', 2) as digest, c.id as owner_id from task_commands c join object_catalogs k on k.organization_id = c.organization_id
        where c.organization_id = ? and (k.complete_at is null or c.created_at >= k.complete_at - interval '1 day')`);
      await add("artifact", `select a.digest, a.task_id as owner_id from artifact_access a join object_catalogs k on k.organization_id = a.organization_id
        where a.organization_id = ? and k.complete_at is null`);
      await sql.execute("update object_catalogs set complete_at = greatest(complete_at, ?) where organization_id = ?", [startedAt, organizationId]);
      return true;
    });
  }

  unused(organizationId: string, limit: number) {
    return this.run(async (sql) => (await sql.execute<Array<{ digest: string }>>(`select o.digest from stored_objects o where o.organization_id = ? and o.status = 'live'
      and not exists (select 1 from object_refs r where r.organization_id = o.organization_id and r.digest = o.digest) order by o.digest limit ?`, [organizationId, limit])).map((row) => row.digest));
  }

  markUnused(organizationId: string, digests: string[]) {
    return this.run(async (sql) => {
      if (!digests.length) return 0;
      await sql.execute(`select 1 from stored_objects where organization_id = ? and digest in (${marks(digests)}) order by digest for update`, [organizationId, ...digests]);
      // A second statement, so that it sees the uses committed by whoever held the lock before.
      return (await sql.execute<unknown[]>(`update stored_objects o set status = 'deleting', updated_at = now() where o.organization_id = ? and o.digest in (${marks(digests)}) and o.status = 'live'
        and not exists (select 1 from object_refs r where r.organization_id = o.organization_id and r.digest = o.digest) returning o.digest`, [organizationId, ...digests])).length;
    });
  }

  unknown(organizationId: string, digests: string[]) {
    return this.run(async (sql) => {
      if (!digests.length) return [];
      const live = new Set((await sql.execute<Array<{ digest: string }>>(`select digest from stored_objects where organization_id = ? and digest in (${marks(digests)}) and status = 'live'`, [organizationId, ...digests])).map((row) => row.digest));
      return digests.filter((digest) => !live.has(digest));
    });
  }

  markUnknown(organizationId: string, digests: string[]) {
    return this.run(async (sql) => {
      for (const digest of digests.toSorted()) await sql.execute(`insert into stored_objects (organization_id, digest, status, updated_at) values (?, ?, 'deleting', now())
        on conflict (organization_id, digest) do update set status = 'deleting', updated_at = now() where stored_objects.status = 'deleted'`, [organizationId, digest]);
    });
  }

  deleteMarked(organizationId: string, remove: (digest: string) => Promise<void>) {
    return this.run(async (sql) => {
      const [marked] = await sql.execute<Array<{ digest: string }>>("select digest from stored_objects where organization_id = ? and status = 'deleting' order by digest limit 1 for update skip locked", [organizationId]);
      if (!marked) return undefined;
      const identity = [organizationId, marked.digest];
      // Only the backfill can add a use to a marked file: an instance on an older release stored it without a claim.
      const used = (await sql.execute<unknown[]>("select 1 from object_refs where organization_id = ? and digest = ? limit 1", identity)).length > 0;
      if (!used) await remove(marked.digest);
      await sql.execute("update stored_objects set status = ?, updated_at = now() where organization_id = ? and digest = ?", [used ? "live" : "deleted", ...identity]);
      return { deleted: !used };
    });
  }

  forgetDeleted(organizationId: string, before: Date) {
    return this.run(async (sql) => { await sql.execute("delete from stored_objects where organization_id = ? and status = 'deleted' and updated_at < ?", [organizationId, before]); });
  }

  startListing(organizationId: string, now: Date, retryAt: Date) {
    return this.run(async (sql) => (await sql.execute<unknown[]>("update object_catalogs set next_listing_at = ? where organization_id = ? and next_listing_at <= ? returning organization_id", [retryAt, organizationId, now])).length > 0);
  }

  finishListing(organizationId: string, nextAt: Date) {
    return this.run(async (sql) => { await sql.execute("update object_catalogs set next_listing_at = ? where organization_id = ?", [nextAt, organizationId]); });
  }

  deleteFinishedDeliveries(processedBefore: Date, failedBefore: Date, limit: number) {
    // Finishing a delivery sets `available_at`, which is indexed with the status.
    return this.run(async (sql) => (await sql.execute<unknown[]>(`delete from outbox_messages where id in (
      select id from outbox_messages where (status = 'processed' and available_at < ?) or (status = 'failed' and available_at < ?) limit ?) returning id`, [processedBefore, failedBefore, limit])).length);
  }
}
