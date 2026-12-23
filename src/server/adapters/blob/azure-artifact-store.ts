import { DefaultAzureCredential } from "@azure/identity";
import { ContainerClient, StorageSharedKeyCredential, type StoragePipelineOptions } from "@azure/storage-blob";
import type { ArtifactStore, ListedObject } from "../../application/ports/artifact-store";
import { assertOrganization, describeObject, objectKey, parseObjectKey } from "./object-identity";

export interface AzureSettings { accountUrl: string; container: string }

const OPTIONS: StoragePipelineOptions = { retryOptions: { maxTries: 3, tryTimeoutInMs: 30_000 } };

/** Azure Blob Storage. Credentials come from the Azure SDK's standard chain unless a test passes an account key. */
export class AzureBlobArtifactStore implements ArtifactStore {
  private readonly container: ContainerClient;
  constructor(settings: AzureSettings, credential?: StorageSharedKeyCredential) {
    this.container = new ContainerClient(`${settings.accountUrl.replace(/\/+$/, "")}/${encodeURIComponent(settings.container)}`, credential ?? new DefaultAzureCredential(), OPTIONS);
  }
  private blob(organizationId: string, digest: string) { return this.container.getBlockBlobClient(objectKey(organizationId, digest)); }
  async put(organizationId: string, bytes: Uint8Array) {
    const stored = describeObject(organizationId, bytes);
    await this.blob(organizationId, stored.digest).upload(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes.byteLength,
      { blobHTTPHeaders: { blobContentType: "application/octet-stream" } });
    return stored;
  }
  async get(organizationId: string, digest: string) {
    try { return await this.blob(organizationId, digest).downloadToBuffer(); }
    catch (error) {
      // A missing container is a 404 too, and must not look like a missing blob.
      const { code, details } = error as { code?: string; details?: { errorCode?: string } };
      if (code === "BlobNotFound" || details?.errorCode === "BlobNotFound") return undefined;
      throw error;
    }
  }
  async delete(organizationId: string, digest: string) { await this.blob(organizationId, digest).deleteIfExists({ deleteSnapshots: "include" }); }
  async *list(organizationId?: string): AsyncGenerator<ListedObject> {
    if (organizationId !== undefined) assertOrganization(organizationId);
    for await (const item of this.container.listBlobsFlat(organizationId === undefined ? {} : { prefix: `${organizationId}/` })) {
      const identity = parseObjectKey(item.name);
      if (identity) yield { ...identity, sizeBytes: item.properties.contentLength ?? 0, modifiedAt: item.properties.lastModified };
    }
  }
  async check() { await this.container.getProperties(); }
}
