import type { ArtifactStore } from "./artifact-store";

/** What a stored file is used for. The owner is the task, or the command for a command payload. */
export type ObjectUse = "artifact" | "original_event" | "command_payload";
export interface StoredFile { digest: string; bytes: Uint8Array }
export interface ObjectClaim extends StoredFile { use: ObjectUse; ownerId: string }

export interface ObjectCatalog {
  /**
   * Records what uses files that were just stored, in the transaction that saves the rows naming them. From here until that
   * transaction ends, cleanup cannot touch the files; one it deleted since the upload is stored again before this returns.
   */
  claim(organizationId: string, claims: ObjectClaim[], store: ArtifactStore): Promise<void>;
}

/** The cleanup's view of the catalog. Each method is its own transaction. */
export interface ObjectCatalogMaintenance {
  organizations(): Promise<string[]>;
  /** Whether the uses recorded before the catalog existed have all been added. */
  complete(organizationId: string): Promise<boolean>;
  /** Goes back a day before the newest row read, so that files stored by an instance on an older release are seen. */
  rewind(organizationId: string): Promise<void>;
  /** Adds the uses found in the next batch of rows. True when there was nothing left to read. */
  backfill(organizationId: string, startedAt: Date): Promise<boolean>;
  /** Files in the catalog that nothing uses. */
  unused(organizationId: string, limit: number): Promise<string[]>;
  /** Marks those files for deletion, unless something started using them. Returns how many were marked. */
  markUnused(organizationId: string, digests: string[]): Promise<number>;
  /** Those of the given files that are not in use according to the catalog. */
  unknown(organizationId: string, digests: string[]): Promise<string[]>;
  markUnknown(organizationId: string, digests: string[]): Promise<void>;
  /** Deletes one marked file through the callback, holding off anyone who wants to use it. Undefined when none is marked. */
  deleteMarked(organizationId: string, remove: (digest: string) => Promise<void>): Promise<{ deleted: boolean } | undefined>;
  forgetDeleted(organizationId: string, before: Date): Promise<void>;
  /** Takes the turn to list the store when a listing is due, so that one worker does it. */
  startListing(organizationId: string, now: Date, retryAt: Date): Promise<boolean>;
  finishListing(organizationId: string, nextAt: Date): Promise<void>;
  /** Deletes up to `limit` finished deliveries that ended before the given times. Returns how many. */
  deleteFinishedDeliveries(processedBefore: Date, failedBefore: Date, limit: number): Promise<number>;
}
