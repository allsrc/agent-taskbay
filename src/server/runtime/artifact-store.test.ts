import { describe, expect, it } from "vitest";
import { loadArtifactStoreConfig } from "./artifact-store";

describe("artifact store settings", () => {
  it("uses the filesystem unless told otherwise", () => {
    expect(loadArtifactStoreConfig({})).toEqual({ kind: "filesystem" });
    expect(loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: " " })).toEqual({ kind: "filesystem" });
    expect(() => loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: "gcs" })).toThrow("Invalid A2A_ARTIFACT_STORE: use filesystem, s3, azure-blob.");
  });
  it("reads S3 settings and normalizes the prefix", () => {
    expect(loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: "s3", A2A_ARTIFACT_S3_BUCKET: "files" })).toEqual({ kind: "s3", settings: { bucket: "files", region: undefined, endpoint: undefined, prefix: "" } });
    expect(loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: "s3", A2A_ARTIFACT_S3_BUCKET: "files", A2A_ARTIFACT_S3_REGION: "eu-west-1", A2A_ARTIFACT_S3_ENDPOINT: "http://minio:9000", A2A_ARTIFACT_S3_PREFIX: "/prod/taskbay/" }))
      .toEqual({ kind: "s3", settings: { bucket: "files", region: "eu-west-1", endpoint: "http://minio:9000", prefix: "prod/taskbay/" } });
    expect(() => loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: "s3" })).toThrow("A2A_ARTIFACT_S3_BUCKET is required for the s3 artifact store.");
  });
  it("reads Azure settings", () => {
    const azure = { A2A_ARTIFACT_STORE: "azure-blob", A2A_ARTIFACT_AZURE_ACCOUNT_URL: "https://acme.blob.core.windows.net" };
    expect(loadArtifactStoreConfig({ ...azure, A2A_ARTIFACT_AZURE_CONTAINER: "taskbay" })).toEqual({ kind: "azure-blob", settings: { accountUrl: "https://acme.blob.core.windows.net", container: "taskbay" } });
    expect(() => loadArtifactStoreConfig(azure)).toThrow("A2A_ARTIFACT_AZURE_CONTAINER is required");
  });
  it("refuses a URL that carries a secret, without repeating it", () => {
    for (const url of ["https://acme.blob.core.windows.net?sig=s3cret", "https://user:s3cret@acme.test", "acme.test", "http://acme.test"]) {
      const load = () => loadArtifactStoreConfig({ A2A_ARTIFACT_STORE: "azure-blob", A2A_ARTIFACT_AZURE_CONTAINER: "c", A2A_ARTIFACT_AZURE_ACCOUNT_URL: url });
      expect(load).toThrow("A2A_ARTIFACT_AZURE_ACCOUNT_URL must be a plain https URL.");
      expect(load).not.toThrow("s3cret");
    }
  });
});
