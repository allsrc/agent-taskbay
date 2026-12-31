import type { MikroORM } from "@mikro-orm/core";
import { withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import type { PersonActor } from "../application/ports/actor";
import { authorize } from "../application/services/authorization";
import { SdkExtendedCardGateway } from "../adapters/a2a/extended-card-gateway";
import { FetchExtendedCardService } from "../application/services/fetch-extended-card";
import { viewExtendedCard } from "../../shared/extended-card";
import { accessFor } from "./access";
import { agentCredentials } from "./agent-credentials";
import { publicSecurityRateLimit } from "./rate-limit";

export async function refreshExtendedCard(actor: PersonActor, agentId: string) {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    authorize(access.actor, "administer");
    await publicSecurityRateLimit("extended-card");
    const snapshot = await new FetchExtendedCardService(createPersistenceRepositories(em, access).agents, new SdkExtendedCardGateway(agentCredentials()))
      .fetch(actor.organizationId, agentId);
    return snapshot ? viewExtendedCard(snapshot.normalizedCardJson, snapshot.fetchedAt) : undefined;
  });
}

export async function readExtendedCard(actor: PersonActor, agentId: string, orm?: MikroORM) {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    // Partial skill views must not reveal extra skills the person has not been granted.
    if (!access.allows(agentId, "read")) return undefined;
    const snapshot = await createPersistenceRepositories(em, access).agents.findLatestExtendedCardSnapshot(actor.organizationId, agentId);
    return snapshot ? viewExtendedCard(snapshot.normalizedCardJson, snapshot.fetchedAt) : undefined;
  }, orm);
}
