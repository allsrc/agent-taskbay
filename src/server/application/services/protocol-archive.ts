import { decodeBinary } from "../../domain/binary";
import type { JsonValue, TaskEventRecord } from "../../domain/persistence-model";
import { MAX_STORED_BYTES, type ArtifactStore } from "../ports/artifact-store";
import type { StoredFile } from "../ports/object-catalog";
import { createHash } from "node:crypto";
import { eventDigest } from "./event-identity";
import { object } from "./task-projection";

/** Verify archives and recreate content references before activation, outside the task lock. */
export async function restoreArchivedEvent(row: TaskEventRecord, store: ArtifactStore, onBinary?: (files: StoredFile[]) => Promise<void>): Promise<TaskEventRecord> {
  const envelope = object(row.payloadJson);
  const key = envelope.originalEventObjectKey;
  if (typeof key !== "string") return row;
  const [organization, digest, extra] = key.split("/");
  if (organization !== row.organizationId || extra || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid protocol archive scope.");
  const bytes = await store.get(row.organizationId, digest);
  if (!bytes || createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Protocol archive missing or corrupt.");
  let original: JsonValue;
  try { original = JSON.parse(Buffer.from(bytes).toString("utf8")); }
  catch { throw new Error("Protocol archive contains invalid JSON."); }
  if (eventDigest(original) !== row.payloadDigest) throw new Error("Protocol archive event digest mismatch.");
  const restored = await externalizeBinary(original, row.organizationId, store);
  await onBinary?.(restored.binaries);
  const safe = restored.event;
  // User input was archived before being wrapped in its task-scoped Message.
  const previous = object(envelope.event);
  const event = previous.message && !object(safe).message ? {
    message: { ...object(safe), taskId: object(previous.message).taskId, contextId: object(previous.message).contextId },
  } as JsonValue : safe;
  return { ...row, payloadJson: { ...envelope, event } as JsonValue };
}

/** What a part carries as a file, in the current or the older form. */
export function inlineBinary(part: unknown): string | undefined {
  const { raw, file } = object(part);
  const bytes = object(file).bytes;
  return typeof raw === "string" ? raw : typeof bytes === "string" ? bytes : undefined;
}

/**
 * Moves the files of an event to the store and leaves a reference. A file that cannot be kept becomes a line that says so: the rest of what
 * the agent sent, such as its question, must not be lost with it.
 */
export async function externalizeBinary(event: JsonValue, organizationId: string, store: ArtifactStore) {
  let changed = false;
  const binaries: StoredFile[] = [];
  const visit = async (value: JsonValue, isPart = false): Promise<JsonValue> => {
    if (Array.isArray(value)) return Promise.all(value.map((child) => visit(child, isPart)));
    if (!value || typeof value !== "object") return value;
    const result = { ...value };
    const legacyFile = object(value.file);
    const raw = isPart ? inlineBinary(value) : undefined;
    if (raw !== undefined) {
      const name = typeof value.filename === "string" ? value.filename : typeof legacyFile.name === "string" ? legacyFile.name : "artifact";
      const bytes = decodeBinary(raw);
      if (!bytes || bytes.byteLength > MAX_STORED_BYTES)
        return { text: `[The file ${JSON.stringify(name)} was not kept: ${bytes ? "it is larger than 16 MB" : "its content is damaged"}.]` };
      const saved = await store.put(organizationId, bytes);
      binaries.push({ digest: saved.digest, bytes });
      delete result.raw; delete result.file;
      result.url = `/api/artifacts/${saved.digest}`;
      result.mediaType = typeof value.mediaType === "string" ? value.mediaType : typeof legacyFile.mimeType === "string" ? legacyFile.mimeType : "application/octet-stream";
      result.metadata = { ...object(value.metadata), agentTaskbayObject: { objectKey: saved.objectKey, digest: saved.digest, sizeBytes: saved.sizeBytes } } as JsonValue;
      result.filename = name;
      changed = true;
    }
    for (const [key, child] of Object.entries(result)) result[key] = await visit(child, key === "parts");
    return result;
  };
  const safe = await visit(event);
  if (!changed) return { event: safe, binaries };
  const bytes = Buffer.from(JSON.stringify(event));
  // Several large files together: each one is kept, only the copy of the whole event is not.
  if (bytes.byteLength > MAX_STORED_BYTES) return { event: safe, binaries };
  const saved = await store.put(organizationId, bytes);
  return { event: safe, binaries, originalEventObjectKey: saved.objectKey, original: { digest: saved.digest, bytes } satisfies StoredFile };
}
