import type { MikroORM } from "@mikro-orm/core";
import { withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import type { PersonActor } from "../application/ports/actor";
import { AuthorizationError } from "../application/ports/identity";
import { accessFor } from "./access";

export { sidebandExtensionUris, understoodExtensions } from "../adapters/a2a/extension-config";

/** Extension URIs the agent's latest discovered card advertises. */
export async function advertisedExtensionUris(actor: PersonActor, agentId: string, orm?: MikroORM): Promise<string[]> {
  return withRequestEntityManager(async (em) => {
    const { agents } = createPersistenceRepositories(em);
    if (!(await accessFor(em, actor)).discovers(agentId) || !await agents.findById(actor.organizationId, agentId)) throw new AuthorizationError();
    const snapshot = await agents.findLatestCardSnapshot(agentId);
    const card = snapshot?.normalizedCardJson as { capabilities?: { extensions?: Array<{ uri?: unknown }> } } | undefined;
    return (card?.capabilities?.extensions ?? []).map((extension) => extension.uri).filter((uri): uri is string => typeof uri === "string");
  }, orm);
}
