import { createHash } from "node:crypto";
import type { ArtifactStore, ListedObject } from "../ports/artifact-store";

export interface CopyReport { copied: number; present: number; failed: Array<{ objectKey: string; reason: string }> }

const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/**
 * Copies every object the target does not have yet, so it can be repeated until nothing is left. Bytes are checked against
 * their name before writing and again after reading them back. The source is never changed, and one bad object does not stop
 * the rest. `verify` also reads back the objects that were already there, and replaces the damaged ones.
 */
export async function copyArtifacts(source: ArtifactStore, target: ArtifactStore, options: { verify?: boolean; concurrency?: number; onProgress?: (report: CopyReport) => void } = {}): Promise<CopyReport> {
  const known = new Map<string, number>();
  for await (const item of target.list()) known.set(item.objectKey, item.sizeBytes);
  const report: CopyReport = { copied: 0, present: 0, failed: [] };
  const intact = async (item: ListedObject) => {
    const bytes = await target.get(item.organizationId, item.digest);
    return bytes !== undefined && digestOf(bytes) === item.digest;
  };
  const copy = async (item: ListedObject) => {
    try {
      if (known.get(item.objectKey) === item.sizeBytes && (!options.verify || await intact(item))) { report.present += 1; return; }
      const bytes = await source.get(item.organizationId, item.digest);
      if (!bytes) throw new Error("It disappeared from the source.");
      if (digestOf(bytes) !== item.digest) throw new Error("The source file is damaged: its content does not match its name.");
      await target.put(item.organizationId, bytes);
      if (!await intact(item)) throw new Error("The copy does not match the source.");
      report.copied += 1;
    } catch (error) { report.failed.push({ objectKey: item.objectKey, reason: error instanceof Error ? error.message : String(error) }); }
    finally { options.onProgress?.(report); }
  };
  const running = new Set<Promise<void>>();
  for await (const item of source.list()) {
    const work: Promise<void> = copy(item).finally(() => running.delete(work));
    running.add(work);
    if (running.size >= (options.concurrency ?? 8)) await Promise.race(running);
  }
  await Promise.all(running);
  return report;
}
