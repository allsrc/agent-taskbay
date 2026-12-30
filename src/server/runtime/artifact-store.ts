import type { ArtifactStore, ListedObject } from "../application/ports/artifact-store";
import type { AzureSettings } from "../adapters/blob/azure-artifact-store";
import { FilesystemArtifactStore } from "../adapters/blob/filesystem-artifact-store";
import type { S3Settings } from "../adapters/blob/s3-artifact-store";

export const ARTIFACT_STORES = ["filesystem", "s3", "azure-blob"] as const;
export type ArtifactStoreKind = (typeof ARTIFACT_STORES)[number];
export type ArtifactStoreConfig = { kind: "filesystem" } | { kind: "s3"; settings: S3Settings } | { kind: "azure-blob"; settings: AzureSettings };
type Environment = Readonly<Record<string, string | undefined>>;

/** Reads the settings of one store, by default the one the deployment uses. Throws for a value it could not run with. */
export function loadArtifactStoreConfig(environment: Environment = process.env, kind = environment.A2A_ARTIFACT_STORE?.trim() || "filesystem"): ArtifactStoreConfig {
  const value = (name: string) => environment[name]?.trim() || undefined;
  const required = (name: string) => { const found = value(name); if (!found) throw new Error(`${name} is required for the ${kind} artifact store.`); return found; };
  const url = (name: string, text: string, protocols = ["https:", "http:"]) => {
    const parsed = URL.canParse(text) ? new URL(text) : undefined;
    // A key or a shared access signature in the URL would end up in logs and process listings.
    if (!parsed || !protocols.includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error(`${name} must be a plain ${protocols.map((item) => item.slice(0, -1)).join(" or ")} URL.`);
    return text;
  };
  if (kind === "filesystem") return { kind };
  if (kind === "s3") {
    const endpoint = value("A2A_ARTIFACT_S3_ENDPOINT");
    const prefix = value("A2A_ARTIFACT_S3_PREFIX")?.replace(/^\/+|\/+$/g, "");
    return { kind, settings: { bucket: required("A2A_ARTIFACT_S3_BUCKET"), region: value("A2A_ARTIFACT_S3_REGION"),
      endpoint: endpoint && url("A2A_ARTIFACT_S3_ENDPOINT", endpoint), prefix: prefix ? `${prefix}/` : "" } };
  }
  if (kind === "azure-blob") return { kind, settings: { accountUrl: url("A2A_ARTIFACT_AZURE_ACCOUNT_URL", required("A2A_ARTIFACT_AZURE_ACCOUNT_URL"), ["https:"]), container: required("A2A_ARTIFACT_AZURE_CONTAINER") } };
  throw new Error(`Invalid A2A_ARTIFACT_STORE: use ${ARTIFACT_STORES.join(", ")}.`);
}

/** The cloud SDKs load only for the store that needs them. */
export async function openArtifactStore(config: ArtifactStoreConfig): Promise<ArtifactStore> {
  if (config.kind === "s3") return new (await import("../adapters/blob/s3-artifact-store")).S3ArtifactStore(config.settings);
  if (config.kind === "azure-blob") return new (await import("../adapters/blob/azure-artifact-store")).AzureBlobArtifactStore(config.settings);
  return new FilesystemArtifactStore();
}

/** Opens the configured store on first use, so importing this module reads no settings (the build imports it too). */
class ConfiguredArtifactStore implements ArtifactStore {
  private opened?: Promise<ArtifactStore>;
  private async store() { return this.opened ??= openArtifactStore(loadArtifactStoreConfig()); }
  async put(organizationId: string, bytes: Uint8Array) { return (await this.store()).put(organizationId, bytes); }
  async get(organizationId: string, digest: string) { return (await this.store()).get(organizationId, digest); }
  async delete(organizationId: string, digest: string) { return (await this.store()).delete(organizationId, digest); }
  async *list(organizationId?: string): AsyncGenerator<ListedObject> { yield* (await this.store()).list(organizationId); }
  async check() { return (await this.store()).check(); }
}

export const artifactStore: ArtifactStore = new ConfiguredArtifactStore();
