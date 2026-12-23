import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import type { ArtifactStore, ListedObject } from "../../application/ports/artifact-store";
import { assertOrganization, describeObject, objectKey, parseObjectKey } from "./object-identity";

export interface S3Settings { bucket: string; region?: string; endpoint?: string; prefix: string }

/** Amazon S3 and services that speak its API. Credentials come from the AWS SDK's standard chain unless a test passes its own. */
export class S3ArtifactStore implements ArtifactStore {
  private readonly client: S3Client;
  constructor(private readonly settings: S3Settings, credentials?: S3ClientConfig["credentials"]) {
    this.client = new S3Client({
      ...(settings.region ? { region: settings.region } : {}), ...(credentials ? { credentials } : {}),
      // Other services rarely resolve one host name per bucket.
      ...(settings.endpoint ? { endpoint: settings.endpoint, forcePathStyle: true } : {}),
      maxAttempts: 3,
      // The SDK waits forever by default, which would hold a worker on a dead connection.
      requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000, throwOnRequestTimeout: true },
      // The signature already covers the body's SHA-256; not every compatible service accepts the newer checksum headers.
      requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    });
  }
  private target(organizationId: string, digest: string) { return { Bucket: this.settings.bucket, Key: this.settings.prefix + objectKey(organizationId, digest) }; }
  async put(organizationId: string, bytes: Uint8Array) {
    const stored = describeObject(organizationId, bytes);
    await this.client.send(new PutObjectCommand({ ...this.target(organizationId, stored.digest), Body: bytes, ContentLength: bytes.byteLength, ContentType: "application/octet-stream" }));
    return stored;
  }
  async get(organizationId: string, digest: string) {
    try {
      const response = await this.client.send(new GetObjectCommand(this.target(organizationId, digest)));
      return await response.Body!.transformToByteArray();
    } catch (error) {
      // A missing bucket is a 404 too, and must not look like a missing object.
      if ((error as Error).name === "NoSuchKey") return undefined;
      throw error;
    }
  }
  async delete(organizationId: string, digest: string) { await this.client.send(new DeleteObjectCommand(this.target(organizationId, digest))); }
  async *list(organizationId?: string): AsyncGenerator<ListedObject> {
    if (organizationId !== undefined) assertOrganization(organizationId);
    const { bucket, prefix } = this.settings;
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: organizationId === undefined ? prefix : `${prefix}${organizationId}/`, ContinuationToken: token }));
      for (const item of page.Contents ?? []) {
        const identity = parseObjectKey(item.Key!.slice(prefix.length));
        if (identity) yield { ...identity, sizeBytes: item.Size ?? 0, modifiedAt: item.LastModified! };
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }
  /** Lists instead of asking for the bucket's header, because a failed HEAD has no body to say why. */
  async check() { await this.client.send(new ListObjectsV2Command({ Bucket: this.settings.bucket, Prefix: this.settings.prefix, MaxKeys: 1 })); }
}
