import type { PersonActor } from "../ports/actor";
import type { AuditPorts, AuditQuery, AuditRow, AuditUnitOfWork } from "../ports/audit";
import { AuthorizationError } from "../ports/identity";
import { isAdministrator } from "./authorization";

export const MAX_AUDIT_PAGE = 200;
export class AuditError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

const MEMBERSHIP_FIELDS = ["fromMembershipId", "toMembershipId", "delegateMembershipId", "reviewerMembershipId", "assignedMembershipId", "targetMembershipId", "membershipId", "subjectId"];
/** The sender of a message that Taskbay held back, and the person that a change of people, teams or access is about. */
const USER_FIELDS = ["senderUserId", "userId"];
/** Entries about a person whose subject is a membership. Those of older releases, and of provisioning, name the person nowhere else. */
const ABOUT_MEMBER = /^(member|identity)\./;
const ids = (row: AuditRow, fields: string[]) => fields.map((field) => row.data[field]).filter((id): id is string => typeof id === "string");

/**
 * Read-only access to the organization's workflow history. The organization-wide trail is for administrators; any
 * member who can read a task's agent may read that one task's trail, which excludes identity and access facts.
 */
export class AuditQueryService {
  constructor(private readonly work: AuditUnitOfWork, private readonly encode: (row: AuditRow) => string) {}

  async page(principal: PersonActor, query: AuditQuery) {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > MAX_AUDIT_PAGE) throw new AuditError(`limit must be 1–${MAX_AUDIT_PAGE}.`, 400);
    if (query.since && query.until && query.since > query.until) throw new AuditError("The start of the range is after its end.", 400);
    return this.work.run(principal, async (ports) => {
      await this.authorizeScope(ports, principal.organizationId, query.taskId);
      const rows = await ports.audit.page(principal.organizationId, query);
      const visible = rows.slice(0, query.limit);
      const memberships = [...new Set(visible.flatMap((row) => [...ids(row, MEMBERSHIP_FIELDS), ...(row.subjectId && ABOUT_MEMBER.test(row.kind) ? [row.subjectId] : [])]))];
      const users = [...new Set(visible.flatMap((row) => [...(row.actorUserId ? [row.actorUserId] : []), ...ids(row, USER_FIELDS)]))];
      const tasks = [...new Set(visible.flatMap((row) => row.taskId ? [row.taskId] : []))];
      const agentIds = [...new Set(visible.flatMap((row) => row.agentId ? [row.agentId] : []))];
      const [people, context, agents] = await Promise.all([ports.names(principal.organizationId, users, memberships), ports.taskContext(principal.organizationId, tasks),
        ports.agentNames(principal.organizationId, agentIds)]);
      return { entries: visible, people, context, agents, next: rows.length > query.limit ? this.encode(visible.at(-1)!) : null };
    });
  }

  private async authorizeScope(ports: AuditPorts, organizationId: string, taskId?: string) {
    if (!taskId) {
      if (!isAdministrator(ports.actor)) throw new AuthorizationError();
      return;
    }
    // Same visibility as the task itself: no read grant means it does not exist for this member.
    const task = await ports.tasks.findById(organizationId, taskId);
    if (!task || !ports.canRead(task.agentId, task.skillId ?? null)) throw new AuditError("Task not found.", 404);
  }
}
