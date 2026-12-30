import type { MikroORM } from "@mikro-orm/core";
import { ArtifactAccessEntity, TaskEntity } from "../adapters/db/entities";
import { withRequestEntityManager } from "../adapters/db/orm";
import { taskAccessFilter } from "../adapters/db/security-repository";

/** Whether the file belongs to a task the signed-in person may read. */
export async function authorizedArtifact(organizationId: string, digest: string, orm?: MikroORM) {
  return withRequestEntityManager(async (em) => {
    const links = await em.find(ArtifactAccessEntity, {organizationId, digest});
    const visible = links.length ? await em.findOne(TaskEntity, {organizationId, id: {$in: links.map((link) => link.taskId)},
      $and: [await taskAccessFilter(em)] }) : undefined;
    return Boolean(visible);
  }, orm);
}
