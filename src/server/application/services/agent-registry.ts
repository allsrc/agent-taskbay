import type { AgentDirectory, AgentRegistry, RegistryPorts, RegistryUnitOfWork, StoredCard } from "../ports/agent-registry";
import { systemActor, type Actor } from "../ports/actor";
import { AgentCatalogService, catalogEntry } from "./agent-catalog";
import { authorize } from "./authorization";

/** Environment and older agents belong only to the organization every installation starts with. */
const HOME_ORGANIZATION = "local";

type Work<T> = (catalog: AgentCatalogService, ports: RegistryPorts) => Promise<T>;

/** Who may see, add and remove agents. An agent somebody may not see does not exist for them. */
export class AgentRegistryService implements AgentDirectory {
  private imported?: Promise<void>;

  constructor(private readonly options: { unitOfWork: RegistryUnitOfWork; environmentUrls: () => string[]; legacyUrls: () => Promise<string[]> }) {}

  /** The registry as this actor sees it. Every actor's view waits for the same one import of older agents. */
  as(actor: Actor): AgentRegistry {
    const execute = async <T>(work: Work<T>) => {
      await this.importOnce(actor);
      return this.run(actor, work);
    };
    const visible = async (catalog: AgentCatalogService, { access }: RegistryPorts) => (await catalog.list()).filter((agent) => access.discovers(agent.id));
    const find = async (catalog: AgentCatalogService, { access }: RegistryPorts, id: string) => {
      const agent = await catalog.get(id);
      return agent && access.discovers(agent.id) ? agent : undefined;
    };
    /** The outcome of a check counts only for an agent this actor may see. */
    const record = (id: string, write: (catalog: AgentCatalogService, agentId: string) => Promise<void>) => execute(async (catalog, ports) => {
      const agent = await find(catalog, ports, id);
      if (!agent) throw new Error("Unknown agent.");
      await write(catalog, agent.id);
    });
    return {
      list: () => execute(visible),
      get: (id) => execute((catalog, ports) => find(catalog, ports, id)),
      catalog: (understood) => execute(async (catalog, ports) => {
        const agents = await visible(catalog, ports);
        const health = new Map((await ports.agents.listByOrganization(ports.organization.id)).map((agent) => [agent.id, agent]));
        const cards = new Map<string, { card?: StoredCard; extended?: StoredCard }>();
        for (const card of await ports.cards.latest(agents.map((agent) => agent.id)))
          cards.set(card.agentId, { ...cards.get(card.agentId), [card.kind === "extended" ? "extended" : "card"]: card });
        return agents.map((agent) => catalogEntry(agent, health.get(agent.id)!, cards.get(agent.id) ?? {}, ports.access, understood));
      }),
      add: (cardUrl, nickname) => execute(async (catalog, ports) => {
        administer(ports);
        const agent = await catalog.add(cardUrl, nickname);
        await ports.audit.append(ports.organization.id, ports.access.actor, { action: "agent.registered", targetId: agent.id, agentId: agent.id });
        return agent;
      }),
      remove: (id) => execute(async (catalog, ports) => {
        administer(ports);
        const agent = await catalog.get(id);
        const removed = agent !== undefined && await catalog.remove(agent.id);
        if (removed) await ports.audit.append(ports.organization.id, ports.access.actor, { action: "agent.removed", targetId: agent.id, agentId: agent.id });
        return removed;
      }),
      recordDiscovery: (id, snapshot) => record(id, (catalog, agentId) => catalog.recordDiscovery(agentId, snapshot)),
      recordFailure: (id) => record(id, (catalog, agentId) => catalog.recordFailure(agentId)),
    };
  }

  private run<T>(actor: Actor, work: Work<T>) {
    return this.options.unitOfWork.run(actor, async (ports) => {
      const catalog = new AgentCatalogService(ports.agents, ports.organization.id, ports.organization.slug === HOME_ORGANIZATION ? this.options.environmentUrls() : []);
      await catalog.seedEnvironment();
      return work(catalog, ports);
    });
  }

  private async importOnce(actor: Actor) {
    if (!this.imported && actor.kind === "person" && await this.options.unitOfWork.run(actor, async ({ organization }) => organization.slug) !== HOME_ORGANIZATION) return;
    if (!this.imported) {
      const attempt = this.imported = this.importOlderAgents();
      // The next request tries again, for example after someone repaired the file.
      void attempt.catch(() => { if (this.imported === attempt) this.imported = undefined; });
    }
    await this.imported;
  }

  private async importOlderAgents() {
    const urls = await this.options.legacyUrls();
    await this.run(systemActor("registry-import"), async (catalog, { access, audit, organization }) => {
      for (const id of await catalog.importLegacy(urls)) await audit.append(organization.id, access.actor, { action: "agent.registered", targetId: id, agentId: id });
    });
  }
}

/** Uses the role the person has now, not the one they had when the actor was made. */
function administer({ access: { actor } }: RegistryPorts) { if (actor.kind !== "system") authorize(actor, "administer"); }
