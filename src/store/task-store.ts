"use client";

import { create } from "zustand";
import type { DurableTaskView } from "../shared/task-types";

interface TaskStoreState {
  tasks: Record<string, DurableTaskView>;
  loaded: boolean;
  error?: string;
  revision: number;
  upsertTask: (task: DurableTaskView) => void;
  replaceTasks: (tasks: DurableTaskView[], expectedRevision: number) => boolean;
  fail: (message: string) => void;
}

/** Disposable server projection cache. Pending user turns live only in the composer. */
export const useTaskStore = create<TaskStoreState>()((set, get) => ({
  tasks: {}, loaded: false, revision: 0,
  upsertTask: (task) => set((state) => {
    const current = state.tasks[task.localId];
    if (current?.version !== undefined && (task.version === undefined || task.version < current.version)) return state;
    return { tasks: { ...state.tasks, [task.localId]: task }, revision: state.revision + 1 };
  }),
  replaceTasks: (tasks, expectedRevision) => {
    // A send can commit while a paginated read is in flight. Read again before
    // replacing, so an earlier page cannot erase the new committed snapshot.
    if (get().revision !== expectedRevision) return false;
    set({ tasks: Object.fromEntries(tasks.map((task) => [task.localId, task])), loaded: true, error: undefined });
    return true;
  },
  fail: (error) => set({ error }),
}));
