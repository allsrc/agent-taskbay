import type { MikroORM } from "@mikro-orm/core";
import { ArtifactAccessEntity, TaskEntity } from "../adapters/db/entities";
import { withRequestEntityManager } from "../adapters/db/orm";
import { taskFilter } from "../adapters/db/security-repository";
import type { PersonActor } from "../application/ports/actor";
import { accessFor } from "./access";

/** Whether the file belongs to a task this person may read. */
export async function authorizedArtifact(actor: PersonActor, digest: string, orm?: MikroORM) {
  return withRequestEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const links = await em.find(ArtifactAccessEntity, { organizationId: actor.organizationId, digest });
    return links.length > 0 && await em.count(TaskEntity, { id: { $in: links.map((link) => link.taskId) }, $and: [taskFilter(access)] }) > 0;
  }, orm);
}
