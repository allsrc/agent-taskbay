import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import type { MikroORM, EntityManager } from "@mikro-orm/core";

import { systemActor, type Actor } from "../../application/ports/actor";
import type { AgentDirectory, AgentRegistry } from "../../application/ports/agent-registry";
import { AccessPolicy } from "../../application/services/access-policy";
import { AgentCatalogService } from "../../application/services/agent-catalog";
import { authorize } from "../../application/services/authorization";
import { DatabaseAuditLog } from "./audit-log";
import { bootstrapDefaultLocalOrganization } from "./default-organization";
import { withRequestEntityManager } from "./orm";
import { createPersistenceRepositories } from "./repositories";
import { DatabaseAccessPolicyRepository } from "./security-repository";

/** The legacy file is read for import only and is never overwritten. */
export async function readLegacyAgentUrls(filePath: string): Promise<string[]> {
  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const parsed: unknown = JSON.parse(content);
  if (!Array.isArray(parsed) || parsed.some((entry) =>
    !entry || typeof entry !== "object" || typeof entry.cardUrl !== "string")) {
    throw new Error("Legacy agents.json must be an array of entries with cardUrl strings.");
  }
  return parsed.map((entry: { cardUrl: string }) => entry.cardUrl);
}

interface RegistryOptions {
  orm?: MikroORM;
  legacyFilePath?: string;
  environmentUrls?: () => string[];
}

type Work<T> = (catalog: AgentCatalogService, transaction: EntityManager, organizationId: string) => Promise<T>;

/** Adding and removing agents is for administrators and for Taskbay itself. */
function administer(actor: Actor) { if (actor.kind !== "system") authorize(actor, "administer"); }

async function visibleTo(actor: Actor, transaction: EntityManager): Promise<(agentId: string) => boolean> {
  if (actor.kind === "system") return () => true;
  const policy = new AccessPolicy(actor, await new DatabaseAccessPolicyRepository(transaction).grantsFor(actor));
  return (agentId) => policy.discovers(agentId);
}

export class DatabaseAgentRegistry implements AgentDirectory {
  private importPromise?: Promise<void>;

  constructor(private readonly options: RegistryOptions = {}) {}

  /** The catalog as this actor sees it. Every actor's view waits for the same one import of older agents. */
  as(actor: Actor): AgentRegistry {
    const execute = async <T>(work: Work<T>) => {
      await this.ensureImported(actor);
      return this.withCatalog(actor, work);
    };
    return {
      list: () => execute(async (catalog, transaction) => {
        const visible = await visibleTo(actor, transaction);
        return (await catalog.list()).filter((agent) => visible(agent.id));
      }),
      get: (id) => execute(async (catalog, transaction) => {
        const agent = await catalog.get(id);
        return agent && (await visibleTo(actor, transaction))(agent.id) ? agent : undefined;
      }),
      add: async (cardUrl, nickname) => {
        administer(actor);
        return execute(async (catalog, transaction, organizationId) => {
          const agent = await catalog.add(cardUrl, nickname);
          await new DatabaseAuditLog(transaction).append(organizationId, actor, { action: "agent.registered", targetId: agent.id, agentId: agent.id });
          return agent;
        });
      },
      remove: async (id) => {
        administer(actor);
        return execute(async (catalog, transaction, organizationId) => {
          const agent = await catalog.get(id);
          const removed = await catalog.remove(id);
          if (removed) await new DatabaseAuditLog(transaction).append(organizationId, actor, { action: "agent.removed", targetId: agent!.id, agentId: agent!.id });
          return removed;
        });
      },
      recordDiscovery: (id, snapshot) => execute((catalog) => catalog.recordDiscovery(id, snapshot)),
    };
  }

  private environmentUrls() {
    return this.options.environmentUrls?.() ??
      (process.env.A2A_REGISTERED_AGENTS ?? "").split(",").map((url) => url.trim()).filter(Boolean);
  }

  private async withCatalog<T>(actor: Actor, work: Work<T>) {
    return withRequestEntityManager((entityManager) => entityManager.transactional(async (transaction) => {
      const repositories = createPersistenceRepositories(transaction);
      const organization = actor.kind === "system" ? await bootstrapDefaultLocalOrganization(repositories.organizations) :
        await repositories.organizations.findById(actor.organizationId);
      if (!organization) throw new Error("Unknown catalog organization.");
      // Environment and legacy seeds belong only to the bootstrap local organization.
      const catalog = new AgentCatalogService(repositories.agents, organization.id, organization.slug === "local" ? this.environmentUrls() : []);
      await catalog.seedEnvironment();
      return work(catalog, transaction, organization.id);
    }), this.options.orm);
  }

  private async ensureImported(actor: Actor) {
    if (actor.kind !== "system") {
      const own = await withRequestEntityManager((em) => createPersistenceRepositories(em).organizations.findById(actor.organizationId), this.options.orm);
      if (own?.slug !== "local") return;
    }
    if (!this.importPromise) {
      const attempt = (async () => {
        const filePath = this.options.legacyFilePath ?? join(
          // Runtime operator data must not be bundled into the server output.
          resolve(/* turbopackIgnore: true */ process.env.A2A_DATA_DIR || join(process.cwd(), ".data")), "agents.json",
        );
        const urls = await readLegacyAgentUrls(filePath);
        const importer = systemActor("registry-import");
        await this.withCatalog(importer, async (catalog, transaction, organizationId) => {
          for (const id of await catalog.importLegacy(urls))
            await new DatabaseAuditLog(transaction).append(organizationId, importer, { action: "agent.registered", targetId: id, agentId: id });
        });
      })();
      this.importPromise = attempt;
      void attempt.catch(() => {
        if (this.importPromise === attempt) this.importPromise = undefined;
      });
    }
    await this.importPromise;
  }
}
