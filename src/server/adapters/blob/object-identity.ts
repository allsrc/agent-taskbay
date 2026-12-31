import { createHash } from "node:crypto";
import { MAX_STORED_BYTES, type StoredObject } from "../../application/ports/artifact-store";
import { ExplainedError } from "../../domain/explained-error";

const ORGANIZATION = /^[0-9a-f-]{36}$/i;
const DIGEST = /^[0-9a-f]{64}$/;

export function assertOrganization(organizationId: string) {
  if (!ORGANIZATION.test(organizationId)) throw new Error("Invalid artifact identity.");
}

/** `<organization>/<sha256>`, the same in every backend, so database rows stay valid when files move between them. */
export function objectKey(organizationId: string, digest: string) {
  assertOrganization(organizationId);
  if (!DIGEST.test(digest)) throw new Error("Invalid artifact identity.");
  return `${organizationId}/${digest}`;
}

/** The identity named by a key, or undefined for a key Taskbay did not write. */
export function parseObjectKey(key: string) {
  const [organizationId, digest, extra] = key.split("/");
  return extra === undefined && ORGANIZATION.test(organizationId) && DIGEST.test(digest ?? "") ? { organizationId, digest, objectKey: key } : undefined;
}

export function describeObject(organizationId: string, bytes: Uint8Array): StoredObject {
  if (bytes.byteLength > MAX_STORED_BYTES) throw new ExplainedError("Artifact exceeds the 16 MB persistence limit.");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { objectKey: objectKey(organizationId, digest), digest, sizeBytes: bytes.byteLength };
}
