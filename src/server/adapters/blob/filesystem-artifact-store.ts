import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ArtifactStore, ListedObject } from "../../application/ports/artifact-store";
import { assertOrganization, describeObject, objectKey, parseObjectKey } from "./object-identity";

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export class FilesystemArtifactStore implements ArtifactStore {
  constructor(private readonly directory = resolve(/* turbopackIgnore: true */ process.env.A2A_ARTIFACT_DATA_DIR || join(process.cwd(), ".data", "artifacts"))) {}
  async put(organizationId: string, bytes: Uint8Array) {
    const stored = describeObject(organizationId, bytes);
    const path = join(this.directory, stored.objectKey);
    await mkdir(join(this.directory, organizationId), { recursive: true });
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes, { flag: "wx" });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
    return stored;
  }
  async get(organizationId: string, digest: string) {
    try { return await readFile(join(this.directory, objectKey(organizationId, digest))); }
    catch (error) { if (missing(error)) return undefined; throw error; }
  }
  async delete(organizationId: string, digest: string) { await rm(join(this.directory, objectKey(organizationId, digest)), { force: true }); }
  async *list(organizationId?: string): AsyncGenerator<ListedObject> {
    if (organizationId !== undefined) assertOrganization(organizationId);
    const names = async (path: string) => {
      try { return await readdir(path); }
      catch (error) { if (missing(error) || (error as NodeJS.ErrnoException).code === "ENOTDIR") return []; throw error; }
    };
    for (const organization of organizationId === undefined ? await names(this.directory) : [organizationId]) {
      for (const name of await names(join(this.directory, organization))) {
        const identity = parseObjectKey(`${organization}/${name}`);
        if (!identity) continue;
        try {
          const file = await stat(join(this.directory, identity.objectKey));
          yield { ...identity, sizeBytes: file.size, modifiedAt: file.mtime };
        } catch (error) { if (!missing(error)) throw error; }
      }
    }
  }
  async check() {
    await mkdir(this.directory, { recursive: true });
    await access(this.directory, constants.R_OK | constants.W_OK);
  }
}
