import type { ArtifactStore } from "../ports/artifact-store";
import type { ObjectCatalogMaintenance } from "../ports/object-catalog";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** A file nobody recorded may belong to a transaction that is still running, so it must be at least this old. */
const UNKNOWN_FILE_AGE_MS = DAY_MS;
const LISTING_INTERVAL_MS = 7 * DAY_MS;
const PROCESSED_DELIVERY_MS = 7 * DAY_MS;
const FAILED_DELIVERY_MS = 30 * DAY_MS;
const BATCH = 500;
const DELIVERY_BATCH = 5000;

export interface CleanupReport { unused: number; deleted: number; listed: boolean }
export interface CleanupOptions {
  /** Without it, unused files are counted and kept. */
  apply: boolean;
  /** Lists the store even when that is not due yet. */
  listNow?: boolean;
  signal?: AbortSignal;
  onProgress?: () => void;
}

/**
 * Deletes files that nothing uses: known ones whose last use is gone, and ones the catalog never saw, left by a transaction
 * that failed after its upload. Safe to run in several workers at once and to stop at any point.
 */
export class ArtifactCleaner {
  constructor(private readonly catalog: ObjectCatalogMaintenance, private readonly store: ArtifactStore, private readonly now = () => new Date()) {}

  async run(options: CleanupOptions): Promise<CleanupReport> {
    const total: CleanupReport = { unused: 0, deleted: 0, listed: false };
    for (const organizationId of await this.catalog.organizations()) {
      if (options.signal?.aborted) break;
      const report = await this.clean(organizationId, options);
      total.unused += report.unused; total.deleted += report.deleted; total.listed ||= report.listed;
    }
    return total;
  }

  async deliveries(options: Pick<CleanupOptions, "signal" | "onProgress"> = {}) {
    const now = this.now().getTime();
    let deleted = 0;
    for (let count = DELIVERY_BATCH; count === DELIVERY_BATCH && !options.signal?.aborted;) {
      count = await this.catalog.deleteFinishedDeliveries(new Date(now - PROCESSED_DELIVERY_MS), new Date(now - FAILED_DELIVERY_MS), DELIVERY_BATCH);
      deleted += count;
      options.onProgress?.();
    }
    return deleted;
  }

  private async clean(organizationId: string, options: CleanupOptions): Promise<CleanupReport> {
    const report: CleanupReport = { unused: 0, deleted: 0, listed: false };
    const stopped = () => { options.onProgress?.(); return options.signal?.aborted ?? false; };
    const now = this.now();
    const read = async () => { while (!stopped()) if (await this.catalog.backfill(organizationId, now)) return true; return false; };
    // Nothing is deleted before the uses recorded by earlier releases are known.
    const first = !await this.catalog.complete(organizationId);
    if (first && !await read()) return report;
    const listing = await this.catalog.startListing(organizationId, options.listNow ? new Date("9999-01-01") : now, new Date(now.getTime() + HOUR_MS));
    // During a rolling upgrade an older instance records no uses, so look for them again before trusting the catalog.
    if (!first && (listing || (await this.catalog.unused(organizationId, 1)).length)) {
      await this.catalog.rewind(organizationId);
      if (!await read()) return report;
    }
    if (options.apply) {
      while (!stopped()) {
        const marked = await this.catalog.markUnused(organizationId, await this.catalog.unused(organizationId, BATCH));
        if (!marked) break;
        report.unused += marked;
      }
    } else report.unused += (await this.catalog.unused(organizationId, Number.MAX_SAFE_INTEGER)).length;
    if (listing) {
      const settle = async (batch: string[]) => {
        const unknown = await this.catalog.unknown(organizationId, batch);
        report.unused += unknown.length;
        if (options.apply) await this.catalog.markUnknown(organizationId, unknown);
      };
      let old: string[] = [];
      for await (const file of this.store.list(organizationId)) {
        if (now.getTime() - file.modifiedAt.getTime() < UNKNOWN_FILE_AGE_MS) continue;
        old.push(file.digest);
        if (old.length < BATCH) continue;
        await settle(old);
        old = [];
        if (stopped()) return report;
      }
      await settle(old);
      report.listed = true;
      await this.catalog.finishListing(organizationId, new Date(now.getTime() + LISTING_INTERVAL_MS));
    }
    if (options.apply) {
      while (!stopped()) {
        const result = await this.catalog.deleteMarked(organizationId, (digest) => this.store.delete(organizationId, digest));
        if (!result) break;
        if (result.deleted) report.deleted += 1;
      }
      await this.catalog.forgetDeleted(organizationId, new Date(now.getTime() - DAY_MS));
    }
    return report;
  }
}
