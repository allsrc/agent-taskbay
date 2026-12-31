/** The largest file a store takes. */
export const MAX_STORED_BYTES = 16 * 1024 * 1024;

export interface StoredObject { objectKey: string; digest: string; sizeBytes: number }
export interface ListedObject extends StoredObject { organizationId: string; modifiedAt: Date }

/** Files named by content: one object per organization and SHA-256. Every backend passes the same contract test. */
export interface ArtifactStore {
  /** Writes even when the object exists, so a reused object always gets a new modification time. */
  put(organizationId: string, bytes: Uint8Array): Promise<StoredObject>;
  /** Undefined only when the object does not exist. Any other failure is thrown. */
  get(organizationId: string, digest: string): Promise<Uint8Array | undefined>;
  /** Deleting an object that does not exist succeeds. */
  delete(organizationId: string, digest: string): Promise<void>;
  /** Every stored object, or one organization's, in no particular order. Anything else found in the store is skipped. */
  list(organizationId?: string): AsyncIterable<ListedObject>;
  /** Rejects when the store cannot be reached or used. */
  check(): Promise<void>;
}
