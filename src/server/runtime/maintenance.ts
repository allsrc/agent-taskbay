import type { MikroORM } from "@mikro-orm/core";
import type { EntityManager as SqlEntityManager } from "@mikro-orm/sql";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { ArtifactCleaner } from "../application/services/clean-artifacts";
import { MikroOrmObjectCatalogMaintenance } from "../adapters/db/object-catalog";
import { withJobEntityManager } from "../adapters/db/orm";
import { artifactStore } from "./artifact-store";

/** Whether workers delete unused files (`on`) or only report them. Throws for anything else. */
export function loadArtifactCleanup(environment: Readonly<Record<string, string | undefined>> = process.env): "on" | "report" {
  const value = environment.A2A_ARTIFACT_CLEANUP?.trim() || "on";
  if (value !== "on" && value !== "report") throw new Error("Invalid A2A_ARTIFACT_CLEANUP: use on or report.");
  return value;
}

export function createArtifactCleaner(options: { orm?: MikroORM; store?: ArtifactStore; now?: () => Date } = {}) {
  const catalog = new MikroOrmObjectCatalogMaintenance((work) => withJobEntityManager((em) => em.transactional((transaction) => work(transaction as SqlEntityManager)), options.orm));
  return new ArtifactCleaner(catalog, options.store ?? artifactStore, options.now);
}
