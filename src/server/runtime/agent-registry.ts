import { join, resolve } from "node:path";
import type { MikroORM } from "@mikro-orm/core";
import { DatabaseAgentCardReader } from "../adapters/db/agent-cards";
import { DatabaseAuditLog } from "../adapters/db/audit-log";
import { bootstrapDefaultLocalOrganization } from "../adapters/db/default-organization";
import { readLegacyAgentUrls } from "../adapters/db/legacy-agents";
import { withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import type { AgentDirectory, RegistryUnitOfWork } from "../application/ports/agent-registry";
import type { Actor } from "../application/ports/actor";
import { AgentRegistryService } from "../application/services/agent-registry";
import { accessFor } from "./access";

const registryUnitOfWork = (orm?: MikroORM): RegistryUnitOfWork => ({
  run: (actor, work) => withRequestEntityManager((em) => em.transactional(async (transaction) => {
    const access = await accessFor(transaction, actor);
    const { organizations, agents } = createPersistenceRepositories(transaction, access);
    const organization = actor.kind === "system" ? await bootstrapDefaultLocalOrganization(organizations) : await organizations.findById(actor.organizationId);
    if (!organization) throw new Error("Unknown catalog organization.");
    return work({ access, organization, agents, cards: new DatabaseAgentCardReader(transaction), audit: new DatabaseAuditLog(transaction) });
  }), orm),
  inOrganization: (organizationId, work) => withRequestEntityManager((em) => em.transactional(async (transaction) => {
    const { organizations, agents } = createPersistenceRepositories(transaction);
    const organization = await organizations.findById(organizationId);
    if (!organization) throw new Error("Unknown catalog organization.");
    return work({ organization, agents });
  }), orm),
});

const registeredByEnvironment = () => (process.env.A2A_REGISTERED_AGENTS ?? "").split(",").map((url) => url.trim()).filter(Boolean);

/** The registry's rules on the application database. */
export class DatabaseAgentRegistry implements AgentDirectory {
  private readonly service: AgentRegistryService;

  constructor(options: { orm?: MikroORM; legacyFilePath?: string; environmentUrls?: () => string[] } = {}) {
    this.service = new AgentRegistryService({
      unitOfWork: registryUnitOfWork(options.orm),
      environmentUrls: options.environmentUrls ?? registeredByEnvironment,
      legacyUrls: () => readLegacyAgentUrls(options.legacyFilePath ?? join(
        // Runtime operator data must not be bundled into the server output.
        resolve(/* turbopackIgnore: true */ process.env.A2A_DATA_DIR || join(process.cwd(), ".data")), "agents.json",
      )),
    });
  }

  as(actor: Actor) { return this.service.as(actor); }
  outcomes(organizationId: string) { return this.service.outcomes(organizationId); }
}

let registry: AgentDirectory | undefined;

/** The agent registry. Ask it as someone: `agentRegistry().as(actor)`. */
export function agentRegistry(): AgentDirectory {
  registry ??= new DatabaseAgentRegistry();
  return registry;
}
