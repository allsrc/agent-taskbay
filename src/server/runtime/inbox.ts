import type { MikroORM } from "@mikro-orm/core";
import { withJobEntityManager } from "../adapters/db/orm";
import { DatabaseApprovalGate } from "../adapters/db/approval-gate-repository";
import { MikroOrmDecisionRepository } from "../adapters/db/decision-repository";
import { MikroOrmInboxRepository } from "../adapters/db/inbox-repository";
import { AgentEntity, MembershipEntity, UserEntity } from "../adapters/db/entities";
import { answerBlock, barFor, loadInvolvement, requestBlock } from "../application/services/approval-gate";
import { InboxQueryService, type InboxRequest, type InboxStanding } from "../application/services/inbox-query";
import type { PersonActor } from "../application/ports/actor";
import { accessFor } from "./access";
import { selfReviewAllowed } from "./approval-policy";

/**
 * The caller's authorized inbox. Visibility mirrors task and approval access: administrators see the whole organization,
 * everyone else only agents and skills they hold a read grant for.
 */
export async function readInbox(actor: PersonActor, request: InboxRequest, options: { orm?: MikroORM; now?: () => Date } = {}) {
  return withJobEntityManager(async (em) => {
    const access = await accessFor(em, actor);
    const { scope } = access;
    const now = options.now ?? (() => new Date());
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
      standings: async (rows) => {
        const { organizationId, userId } = actor;
        const decisions = new MikroOrmDecisionRepository(em);
        const gate = new DatabaseApprovalGate(em);
        const selfReview = selfReviewAllowed();
        const approvals = rows.filter((row) => row.kind === "approval");
        const tasks = rows.filter((row) => row.kind === "task");
        const mine = tasks.filter((row) => access.allows(row.agentId, "operate", row.skillId));
        const requests = approvals.length ? await decisions.listRequests(organizationId, { ids: approvals.map((row) => row.id) }, approvals.length) : [];
        const held = await gate.holding(organizationId, mine.map((row) => row.id), now());
        const lost = selfReview ? undefined : await gate.unconfirmedTasks(organizationId, mine.map((row) => row.id), userId);
        // One question about who caused the work, for the approvals and the tasks together.
        const involved = await loadInvolvement({ gate, requests: decisions }, organizationId, requests, selfReview ? [] : [...held.values()].flatMap((task) => task.unanswered));
        const contributes = (taskId: string) => involved.contributors(taskId).some((contributor) => contributor.userId === userId);
        return new Map<string, InboxStanding>([
          ...tasks.map((row): [string, InboxStanding] => [row.id, { blocked: "read_only" }]),
          ...mine.map((row): [string, InboxStanding] => {
            const answer = lost?.get(row.id), blocked = answerBlock(held.get(row.id), contributes, Boolean(answer), selfReview);
            return [row.id, { blocked, ...(blocked === "approval_unknown" ? { readAgain: answer?.readAgain } : {}) }];
          }),
          ...requests.map((request): [string, InboxStanding] => {
            const barred = barFor(request, involved.part(request, userId), selfReview);
            return [request.id, { barred, blocked: requestBlock(request, { access, barred }) }];
          }),
        ]);
      },
    }, { now });
    return service.page({ organizationId: actor.organizationId, membershipId: actor.membershipId, scope: scope === "all" ? undefined : scope }, request);
  }, options.orm);
}
