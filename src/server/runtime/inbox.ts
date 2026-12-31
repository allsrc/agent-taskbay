import type { MikroORM } from "@mikro-orm/core";
import { withJobEntityManager } from "../adapters/db/orm";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmInboxRepository } from "../adapters/db/inbox-repository";
import { AgentEntity, MembershipEntity, UserEntity } from "../adapters/db/entities";
import { barFor, loadInvolvement } from "../application/services/approval-gate";
import { InboxQueryService, type InboxRequest } from "../application/services/inbox-query";
import type { PersonActor } from "../application/ports/actor";
import { accessFor } from "./access";
import { selfReviewAllowed } from "./approval-policy";

/**
 * The caller's authorized inbox. Visibility mirrors task and approval access: administrators see the whole organization,
 * everyone else only agents and skills they hold a read grant for.
 */
export async function readInbox(actor: PersonActor, request: InboxRequest, options: { orm?: MikroORM; now?: () => Date } = {}) {
  return withJobEntityManager(async (em) => {
    const { scope } = await accessFor(em, actor);
    const service = new InboxQueryService(new MikroOrmInboxRepository(em), {
      agents: async (organizationId, ids) => Object.fromEntries((ids.length ? await em.find(AgentEntity, { organizationId, id: { $in: ids } }) : [])
        .map((agent) => [agent.id, agent.nickname || agent.displayName || agent.cardUrl])),
      people: async (organizationId, ids) => {
        const memberships = ids.length ? await em.find(MembershipEntity, { organizationId, id: { $in: ids } }) : [];
        const users = memberships.length ? await em.find(UserEntity, { id: { $in: memberships.map((membership) => membership.userId) } }) : [];
        return Object.fromEntries(memberships.flatMap((membership) => {
          const user = users.find((candidate) => candidate.id === membership.userId);
          return user ? [[membership.id, user.displayName]] : [];
        }));
      },
      barred: async (ids) => {
        if (!ids.length) return new Map();
        const decisions = new MikroOrmDecisionRepository(em);
        const requests = await decisions.listRequests(actor.organizationId, { ids }, ids.length);
        const involved = await loadInvolvement({ gate: new DatabaseApprovalGate(em), requests: decisions }, actor.organizationId, requests);
        return new Map(requests.map((request) => [request.id, barFor(request, involved.part(request, actor.userId), selfReviewAllowed())]));
      },
    }, { now: options.now ?? (() => new Date()) });
    return service.page({ organizationId: actor.organizationId, membershipId: actor.membershipId, scope: scope === "all" ? undefined : scope }, request);
  }, options.orm);
}
