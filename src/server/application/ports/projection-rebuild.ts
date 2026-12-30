import type { TaskEventRecord, TaskRecord } from "../../domain/persistence-model";
import type { DurableTaskView } from "../../../shared/task-types";
import type { StoredFile } from "./object-catalog";

export interface ProjectionRebuildSnapshot {
  task: TaskRecord;
  agentName: string;
  events: TaskEventRecord[];
}
export interface ProjectionRebuildRepository {
  capture(organizationId: string, taskId: string): Promise<ProjectionRebuildSnapshot | undefined>;
  /** Records that the task uses files restored from its archives, before the build is activated. */
  claim(snapshot: ProjectionRebuildSnapshot, files: StoredFile[]): Promise<void>;
  /** Compare task version under its lock; stale builds never activate. */
  activate(snapshot: ProjectionRebuildSnapshot, view: DurableTaskView, binaryDigests?: string[]): Promise<boolean>;
}
