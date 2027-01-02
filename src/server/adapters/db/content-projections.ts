import { createHash } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import { PROJECTION_STATE_VERSION, ProjectionWork, type ProjectionRows, type ProjectionState, type TaskHead, type TouchedKeys } from "../../application/ports/projection";
import type { JsonValue, TaskRecord } from "../../domain/persistence-model";
import type { DurableTaskView, ThreadMessage } from "../../../shared/task-types";
import type { AssembledArtifact } from "../../../shared/parts";
import { ArtifactProjectionEntity, MessageProjectionEntity, ProjectionMarkEntity, TaskProjectionEntity } from "./entities";

type ProjectionScope = Pick<TaskRecord, "id" | "organizationId" | "projectionVersion">;
const scopeOf = (task: ProjectionScope) => ({ organizationId: task.organizationId, taskId: task.id, projectionVersion: task.projectionVersion! });
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
/** Stable row IDs, so replacing a projection keeps the identity of each row. */
const rowId = (task: ProjectionScope, kind: string, remoteId = "") => {
  const hex = createHash("sha256").update(JSON.stringify([task.id, task.projectionVersion, kind, remoteId])).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};
async function clearProjection(em: EntityManager, task: ProjectionScope) {
  const scope = scopeOf(task);
  await em.nativeDelete(MessageProjectionEntity, scope);
  await em.nativeDelete(ArtifactProjectionEntity, scope);
  await em.nativeDelete(ProjectionMarkEntity, scope);
  await em.nativeDelete(TaskProjectionEntity, scope);
}

/** Caller holds the task lock and transaction; replacement and pointer switch commit together. */
export async function replaceContentProjection(em: EntityManager, task: TaskRecord) {
  const view = task.contentJson as unknown as DurableTaskView;
  const scope = scopeOf(task);
  await clearProjection(em, task);
  const { messages, artifacts, ...header } = view;
  em.persist(em.create(TaskProjectionEntity, { id: rowId(task, "task"), ...scope, headerJson: json(header) }));
  for (const [position, message] of messages.entries()) em.persist(em.create(MessageProjectionEntity, {
    id: rowId(task, "message", message.id), ...scope, remoteMessageId: message.id, position, contentJson: json(message),
  }));
  for (const [position, artifact] of artifacts.entries()) em.persist(em.create(ArtifactProjectionEntity, {
    id: rowId(task, "artifact", artifact.artifactId), ...scope, remoteArtifactId: artifact.artifactId, position, contentJson: json(artifact),
  }));
  await em.flush();
}

/** One statement sees the active pointer and all its content in a single MVCC snapshot. */
export async function readContentProjection(em: EntityManager, organizationId: string, taskId: string): Promise<JsonValue | undefined> {
  const rows = await em.getConnection().execute<{ content: JsonValue }[]>(`
    select p.header_json || jsonb_build_object(
      'messages', coalesce((select jsonb_agg(m.content_json order by m.position) from message_projections m
        where m.task_id = p.task_id and m.organization_id = p.organization_id and m.projection_version = p.projection_version), '[]'::jsonb),
      'artifacts', coalesce((select jsonb_agg(a.content_json order by a.position) from artifact_projections a
        where a.task_id = p.task_id and a.organization_id = p.organization_id and a.projection_version = p.projection_version), '[]'::jsonb)
    ) as content from task_projections p join tasks t on t.id = p.task_id and t.organization_id = p.organization_id
      and t.projection_version = p.projection_version where t.organization_id = ? and t.id = ?`,
    [organizationId, taskId], "all", em.getTransactionContext());
  return rows[0]?.content;
}

/** Undefined when nothing usable is saved: a task from before the state existed, a rebuilt one, or a state of another version. */
export async function loadProjectionWork(em: EntityManager, task: TaskRecord): Promise<ProjectionWork | undefined> {
  if ((task.projectionVersion ?? 1) < 2) return undefined;
  const row = await em.findOne(TaskProjectionEntity, scopeOf(task), { refresh: true });
  const state = row?.stateJson as unknown as ProjectionState | null | undefined;
  if (!row || state?.v !== PROJECTION_STATE_VERSION) return undefined;
  return ProjectionWork.resume(json(row.headerJson) as unknown as TaskHead, state);
}

export async function loadProjectionRows(em: EntityManager, task: TaskRecord, work: ProjectionWork, wanted: TouchedKeys) {
  const keys = work.missing(wanted);
  const scope = scopeOf(task);
  const options = { refresh: true, disableIdentityMap: true } as const;
  const rows: ProjectionRows = { messages: [], artifacts: [], marks: [] };
  if (keys.messages.length) rows.messages = (await em.find(MessageProjectionEntity, { ...scope, remoteMessageId: { $in: keys.messages } }, options))
    .map((row) => ({ value: row.contentJson as unknown as ThreadMessage, position: row.position, clock: row.clock === null || row.clock === undefined ? -Infinity : Number(row.clock) }));
  if (keys.artifacts.length) rows.artifacts = (await em.find(ArtifactProjectionEntity, { ...scope, remoteArtifactId: { $in: keys.artifacts } }, options))
    .map((row) => ({ value: row.contentJson as unknown as AssembledArtifact, position: row.position }));
  if (keys.marks.length) rows.marks = (await em.find(ProjectionMarkEntity, { ...scope, digest: { $in: keys.marks.map((mark) => mark.digest) } }, options))
    .map((row) => ({ kind: row.kind as ProjectionRows["marks"][number]["kind"], digest: row.digest, value: row.valueJson }));
  work.load(keys, rows);
}

/** Caller holds the task lock and transaction. A full replay replaces the generation; otherwise only touched rows are written. */
export async function applyProjectionWork(em: EntityManager, task: TaskRecord, work: ProjectionWork) {
  const scope = scopeOf(task);
  if (work.complete) await clearProjection(em, task);
  const { messages, artifacts, marks, removedArtifacts } = work.changes();
  const write = async <T extends object>(rows: T[], save: (batch: T[]) => Promise<unknown>) => {
    for (let offset = 0; offset < rows.length; offset += 500) await save(rows.slice(offset, offset + 500));
  };
  const options = { disableIdentityMap: true, onConflictAction: "merge" } as const;
  await em.upsert(TaskProjectionEntity, { id: rowId(task, "task"), ...scope, headerJson: json(work.head), stateJson: json(work.state) },
    { ...options, onConflictFields: ["taskId", "projectionVersion"] });
  if (removedArtifacts.length) await em.nativeDelete(ArtifactProjectionEntity, { ...scope, remoteArtifactId: { $in: removedArtifacts } });
  await write(messages.map((row) => ({ id: rowId(task, "message", row.value.id), ...scope, remoteMessageId: row.value.id, position: row.position, clock: row.clock, contentJson: json(row.value) })),
    (batch) => em.upsertMany(MessageProjectionEntity, batch, { ...options, onConflictFields: ["taskId", "projectionVersion", "remoteMessageId"] }));
  await write(artifacts.map((row) => ({ id: rowId(task, "artifact", row.value.artifactId), ...scope, remoteArtifactId: row.value.artifactId, position: row.position, contentJson: json(row.value) })),
    (batch) => em.upsertMany(ArtifactProjectionEntity, batch, { ...options, onConflictFields: ["taskId", "projectionVersion", "remoteArtifactId"] }));
  await write(marks.map((row) => ({ ...scope, kind: row.kind, digest: row.digest, valueJson: row.value })),
    (batch) => em.upsertMany(ProjectionMarkEntity, batch, { ...options, onConflictFields: ["taskId", "projectionVersion", "kind", "digest"] }));
}

/** What the agent said last in a status: its newest question, if it waits for an answer. */
export async function readLatestPrompt(em: EntityManager, task: ProjectionScope): Promise<ThreadMessage | undefined> {
  // Without a saved state, right after a rebuild, it is the last one in the thread.
  const rows = await em.getConnection().execute<{ content_json: ThreadMessage }[]>(`select m.content_json from message_projections m
    left join task_projections p on p.task_id = m.task_id and p.projection_version = m.projection_version
    where m.task_id = ? and m.organization_id = ? and m.projection_version = ? and m.content_json->>'role' = 'agent' and m.content_json->>'fromStatus' = 'true'
    order by m.remote_message_id = p.state_json->>'prompt' desc nulls last, m.position desc limit 1`, [task.id, task.organizationId, task.projectionVersion ?? 1], "all", em.getTransactionContext());
  return rows[0]?.content_json;
}
