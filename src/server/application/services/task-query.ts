import type { DurableTaskView, ThreadMessage } from "../../../shared/task-types";
import type { AgentRepository, TaskListQuery, TaskRepository } from "../ports/persistence";
import type { AgentRecord, TaskRecord } from "../../domain/persistence-model";
import type { TaskOrigin } from "../../domain/discovery-mode";
import { encodeTaskCursor } from "../../domain/task-cursor";
import { object } from "./task-projection";
import { readSteering, type SteeringSources } from "./steering";
import { terminalTask } from "../../domain/task-state";
import type { TaskLinkRepository } from "../ports/task-links";
import type { TaskPeople } from "../ports/task-people";

/** What a view can say beyond the task itself. Each part that is left out is missing from the view. */
export interface TaskQuerySources {
  /** Who sent each message, and who tracked a task. */
  people?: TaskPeople;
  /** Where the steering outcome of messages sent to a working task is read from. */
  steering?: SteeringSources;
  links?: TaskLinkRepository;
  canOperate?: (task: TaskRecord) => boolean;
}

/** Someone in Taskbay sent it, but the command does not say who, several people used its ID, or that person is no longer known here. */
const UNKNOWN_SENDER = "Unknown sender";

export class TaskQueryService {
  constructor(private readonly tasks: TaskRepository, private readonly agents: AgentRepository, private readonly sources: TaskQuerySources = {}) {}

  async contentPage(organizationId: string, limit = 100, after?: string) {
    const rows = await this.tasks.listContentPage(organizationId, limit + 1, after);
    const tasks = await this.views(organizationId, rows.slice(0, limit));
    return { tasks, next: rows.length > limit ? tasks.at(-1)!.localId : null };
  }

  /** The newest tasks, positional form for callers that need only the rows. See `listPage` for filters and cursors. */
  async list(organizationId: string, limit = 50, offset = 0, filter = "all", restriction?: { include?: string[]; exclude?: string[] }, origin?: TaskOrigin) {
    return (await this.listPage(organizationId, { limit, offset, filter, restriction, origin })).tasks;
  }

  /** One page of summaries plus `next`, a cursor for the following page (null on the last page). */
  async listPage(organizationId: string, query: TaskListQuery) {
    const limit = query.limit;
    const fetched = await this.tasks.listByOrganization(organizationId, { ...query, limit: limit + 1 });
    const rows = fetched.slice(0, limit);
    const last = rows.at(-1);
    const next = fetched.length > limit && last ? encodeTaskCursor({ updatedAt: last.updatedAt, id: last.id }) : null;
    const agents = new Map((await this.agents.listByOrganization(organizationId)).map((agent) => [agent.id, agent]));
    const tasks = rows.map((task) => ({
      localId: task.id, taskId: task.remoteTaskId!, tenant: task.tenant,
      agentId: task.agentId, agentName: agents.get(task.agentId)?.nickname || agents.get(task.agentId)?.displayName || "Agent",
      state: task.state, kind: "task" as const, title: task.title ?? undefined,
      contextId: task.remoteContextId ?? undefined, origin: task.origin ?? "created",
      createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(),
      messages: [], artifacts: [], referenceLinks: {},
    }));
    return { tasks, next };
  }

  async detail(organizationId: string, localId: string): Promise<DurableTaskView | undefined> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(localId)) return undefined;
    const task = await this.tasks.findById(organizationId, localId);
    if (!task) return undefined;
    const { people, steering, links, canOperate } = this.sources;
    const [view] = await this.views(organizationId, [task]);
    view.canOperate = canOperate?.(task) ?? false;
    view.cancelable = task.kind === "task" && !task.terminalAt && !terminalTask(task.state);
    if (task.origin === "discovered") {
      const names = task.trackedByUserId && people ? await people.names(organizationId, [task.trackedByUserId]) : {};
      view.trackedBy = task.trackedByUserId && names[task.trackedByUserId] ? { userId: task.trackedByUserId, name: names[task.trackedByUserId] } : null;
    }
    if (task.remoteContextId) {
      // Same visibility rules as the list: the repository applies the caller's access filter.
      const siblings = await this.tasks.listByOrganization(organizationId, {
        limit: 20, contextId: task.remoteContextId, agentId: task.agentId, tenant: task.tenant, restriction: { exclude: [task.id] },
      });
      view.contextSiblings = siblings.map((sibling) => ({ localId: sibling.id, taskId: sibling.remoteTaskId ?? sibling.id, state: sibling.state, title: sibling.title ?? undefined, updatedAt: sibling.updatedAt.toISOString() }));
    } else view.contextSiblings = [];
    if (steering) view.steering = await readSteering(task, steering);
    if (links) view.related = await links.findRelated(organizationId, task.id);
    return view;
  }

  /** Every read of content goes through here, so a message has the same sender on a page, in a task and in a stream. */
  private async views(organizationId: string, tasks: readonly TaskRecord[]): Promise<DurableTaskView[]> {
    const agents = new Map<string, AgentRecord | undefined>();
    for (const { agentId } of tasks) if (!agents.has(agentId)) agents.set(agentId, await this.agents.findById(organizationId, agentId));
    const views: DurableTaskView[] = [];
    for (const task of tasks) views.push(await this.view(organizationId, task, agents.get(task.agentId)));
    return this.withSenders(organizationId, views);
  }

  /** Two queries, however many tasks there are. */
  private async withSenders(organizationId: string, views: DurableTaskView[]): Promise<DurableTaskView[]> {
    const { people } = this.sources;
    if (!people) return views;
    const sent = views.flatMap((view) => view.messages.filter((message) => message.role === "user").map((message) => ({ taskId: view.localId, messageId: message.id })));
    const authors = await people.authors(organizationId, sent);
    const names = await people.names(organizationId, [...new Set(authors.flatMap(({ userId }) => userId ?? []))]);
    const senders = new Map(authors.map(({ taskId, messageId, userId, approvalId }) => [JSON.stringify([taskId, messageId]),
      { userId, name: (userId && names[userId]) || UNKNOWN_SENDER, ...(approvalId ? { approvalId } : {}) }]));
    return views.map((view) => ({ ...view, messages: view.messages.map((message): ThreadMessage => {
      const sender = message.role === "user" ? senders.get(JSON.stringify([view.localId, message.id])) : undefined;
      return sender ? { ...message, sender } : message;
    }) }));
  }

  private async view(organizationId: string, task: TaskRecord, agent: AgentRecord | undefined): Promise<DurableTaskView> {
    const view = {
      taskId: task.remoteTaskId ?? task.id, agentId: task.agentId, agentName: agent?.nickname || agent?.displayName || "Agent",
      kind: task.kind === "message" ? "message" : "task", state: task.state,
      createdAt: task.createdAt.toISOString(), updatedAt: task.updatedAt.toISOString(), messages: [], artifacts: [],
      ...object(task.contentJson), localId: task.id, tenant: task.tenant, skillId: task.skillId ?? undefined, version: task.version, referenceLinks: {},
      ...(task.origin === "discovered" ? { origin: "discovered" as const, discoveredAt: task.discoveredAt?.toISOString() } : {}),
    } as DurableTaskView;
    for (const remoteId of new Set(view.messages.flatMap((message) => message.referenceTaskIds ?? []))) {
      const reference = await this.tasks.findByRemoteIdentity({ organizationId, agentId: task.agentId, tenant: task.tenant, remoteTaskId: remoteId });
      if (reference) view.referenceLinks[remoteId] = reference.id;
    }
    return view;
  }
}
