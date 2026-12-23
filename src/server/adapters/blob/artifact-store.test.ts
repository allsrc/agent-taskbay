import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { BlobServiceClient, StorageSharedKeyCredential } from "@azure/storage-blob";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ArtifactStore, ListedObject } from "../../application/ports/artifact-store";
import { copyArtifacts } from "../../application/services/copy-artifacts";
import { AzureBlobArtifactStore } from "./azure-artifact-store";
import { FilesystemArtifactStore } from "./filesystem-artifact-store";
import { S3ArtifactStore } from "./s3-artifact-store";

// One contract for every backend. S3 and Azure run against an emulator when its URL is set, as in CI; see docs/contributing/development.md.
interface Backend { store: ArtifactStore; /** The same service, pointed at a bucket or container that does not exist. */ absent?: ArtifactStore; /** Puts an object there that Taskbay did not write. */ litter(): Promise<void> }
const directories: string[] = [];
const temporary = async () => { const path = await mkdtemp(join(tmpdir(), "taskbay-store-")); directories.push(path); return path; };
afterAll(() => Promise.all(directories.map((path) => rm(path, { recursive: true, force: true }))));

const s3Url = process.env.A2A_TEST_S3_URL;
const azureUrl = process.env.A2A_TEST_AZURE_URL;
const signedIn = (text: string) => {
  const { username, password, protocol, host, pathname } = new URL(text);
  return { user: decodeURIComponent(username), secret: decodeURIComponent(password), base: `${protocol}//${host}${pathname}`.replace(/\/+$/, "") };
};

const backends: Record<string, (() => Promise<Backend>) | undefined> = {
  filesystem: async () => {
    const directory = await temporary();
    return { store: new FilesystemArtifactStore(directory), litter: async () => {
      await writeFile(join(directory, ".DS_Store"), "x");
      await mkdir(join(directory, "lost+found"));
      const organization = randomUUID();
      await mkdir(join(directory, organization));
      await writeFile(join(directory, organization, `${"a".repeat(64)}.${randomUUID()}.tmp`), "x");
    } };
  },
  s3: s3Url === undefined ? undefined : async () => {
    const { user, secret, base } = signedIn(s3Url);
    const credentials = { accessKeyId: user, secretAccessKey: secret };
    const bucket = `taskbay-${randomUUID()}`;
    const client = new S3Client({ endpoint: base, region: "us-east-1", forcePathStyle: true, credentials });
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    const open = (name: string, prefix = "nested/taskbay/") => new S3ArtifactStore({ bucket: name, region: "us-east-1", endpoint: base, prefix }, credentials);
    return { store: open(bucket), absent: open(`absent-${randomUUID()}`), litter: async () => { await open(bucket, "").put(randomUUID(), Buffer.from("outside the prefix")); await open(bucket, "nested/taskbay/other/").put(randomUUID(), Buffer.from("x")); } };
  },
  "azure-blob": azureUrl === undefined ? undefined : async () => {
    const { user, secret, base } = signedIn(azureUrl);
    const credential = new StorageSharedKeyCredential(user, secret);
    const container = `taskbay-${randomUUID()}`;
    const { containerClient } = await new BlobServiceClient(base, credential).createContainer(container);
    const open = (name: string) => new AzureBlobArtifactStore({ accountUrl: base, container: name }, credential);
    return { store: open(container), absent: open(`absent-${randomUUID()}`), litter: async () => { await containerClient.getBlockBlobClient("notes/readme.txt").upload("x", 1); } };
  },
};
const all = async (store: ArtifactStore, organizationId?: string) => { const items: ListedObject[] = []; for await (const item of store.list(organizationId)) items.push(item); return items; };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const [name, open] of Object.entries(backends)) (open ? describe : describe.skip)(`${name} artifact store`, () => {
  it("stores, reads, lists and deletes by content, per organization", async () => {
    const { store, litter } = await open!();
    await store.check();
    expect(await all(store)).toEqual([]);
    const [one, two] = [randomUUID(), randomUUID()];
    const bytes = Buffer.from("héllo\0world");
    const stored = await store.put(one, bytes);
    expect(stored).toEqual({ objectKey: `${one}/${digest(bytes)}`, digest: digest(bytes), sizeBytes: bytes.length });
    expect(Buffer.from((await store.get(one, stored.digest))!)).toEqual(bytes);
    // A view into a larger buffer stores only the view.
    const view = new Uint8Array(Buffer.from("xxinsidexx").buffer.slice(0)).subarray(0, 4);
    expect((await store.get(one, (await store.put(one, view)).digest))).toHaveLength(4);
    // Nothing crosses organizations.
    expect(await store.get(two, stored.digest)).toBeUndefined();
    expect(await all(store, two)).toEqual([]);
    const empty = await store.put(two, new Uint8Array());
    expect(await store.get(two, empty.digest)).toHaveLength(0);
    // Only what Taskbay wrote is listed.
    await litter();
    const listed = await all(store);
    expect(listed.map((item) => item.organizationId).sort()).toEqual([one, one, two].sort());
    expect((await all(store, one)).find((item) => item.digest === stored.digest)).toMatchObject({ ...stored, organizationId: one, modifiedAt: expect.any(Date) });
    // Writing again succeeds and never makes a second object.
    await store.put(one, bytes);
    expect(await all(store)).toHaveLength(3);
    await store.delete(one, stored.digest);
    await store.delete(one, stored.digest);
    expect(await store.get(one, stored.digest)).toBeUndefined();
    expect(await all(store, one)).toHaveLength(1);
  }, 60_000);

  it("rejects a foreign identity and an oversized object", async () => {
    const { store } = await open!();
    for (const [organization, id] of [["../../etc", "a".repeat(64)], [randomUUID(), "../secret"], [randomUUID(), "A".repeat(64)]]) {
      await expect(store.get(organization, id)).rejects.toThrow("Invalid artifact identity.");
      await expect(store.delete(organization, id)).rejects.toThrow("Invalid artifact identity.");
    }
    await expect(all(store, "../..")).rejects.toThrow("Invalid artifact identity.");
    await expect(store.put(randomUUID(), new Uint8Array(16 * 1024 * 1024 + 1))).rejects.toThrow("16 MB");
    const largest = await store.put(randomUUID(), new Uint8Array(16 * 1024 * 1024));
    expect(largest.sizeBytes).toBe(16 * 1024 * 1024);
  }, 60_000);

  it("never reports a missing bucket or container as a missing object", async () => {
    const { absent } = await open!();
    if (!absent) return;
    await expect(absent.check()).rejects.toThrow();
    await expect(absent.get(randomUUID(), "a".repeat(64))).rejects.toThrow();
  }, 60_000);

  it("receives a verified copy from the filesystem, and can be repeated", async () => {
    const source = new FilesystemArtifactStore(await temporary());
    const { store } = await open!();
    const organization = randomUUID();
    for (let index = 0; index < 20; index += 1) await source.put(organization, Buffer.from(`file ${index}`));
    expect(await copyArtifacts(source, store)).toEqual({ copied: 20, present: 0, failed: [] });
    await source.put(organization, Buffer.from("written during the copy"));
    expect(await copyArtifacts(source, store)).toEqual({ copied: 1, present: 20, failed: [] });
    expect(await copyArtifacts(source, store, { verify: true })).toEqual({ copied: 0, present: 21, failed: [] });
    expect((await all(store)).map((item) => item.objectKey).sort()).toEqual((await all(source)).map((item) => item.objectKey).sort());
  }, 60_000);
});

(s3Url ? describe : describe.skip)("s3 listing", () => {
  it("continues past the first page of 1,000", async () => {
    const { store } = await backends.s3!();
    const organization = randomUUID();
    for (let first = 0; first < 1_005; first += 67) await Promise.all(Array.from({ length: 67 }, (_, offset) => store.put(organization, Buffer.from(String(first + offset)))));
    expect(new Set((await all(store)).map((item) => item.digest)).size).toBe(1_005);
  }, 60_000);
});

describe("copying artifacts", () => {
  it("reports damaged files, copies the rest, and repairs damaged copies when asked to verify", async () => {
    const [from, to] = [await temporary(), await temporary()];
    const [source, target] = [new FilesystemArtifactStore(from), new FilesystemArtifactStore(to)];
    const organization = randomUUID();
    const good = await source.put(organization, Buffer.from("good"));
    const bad = await source.put(organization, Buffer.from("fine"));
    await writeFile(join(from, bad.objectKey), "evil");
    const report = await copyArtifacts(source, target);
    expect(report).toEqual({ copied: 1, present: 0, failed: [{ objectKey: bad.objectKey, reason: expect.stringContaining("damaged") }] });
    expect(await target.get(organization, bad.digest)).toBeUndefined();
    await writeFile(join(to, good.objectKey), "gone");
    expect(await copyArtifacts(source, target)).toMatchObject({ copied: 0, present: 1 });
    expect(await copyArtifacts(source, target, { verify: true })).toMatchObject({ copied: 1, present: 0 });
    expect(Buffer.from((await target.get(organization, good.digest))!).toString()).toBe("good");
  });
});
