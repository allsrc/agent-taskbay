"use client";

import { Plus } from "lucide-react";
import { CopyIdButton } from "@/components/patterns/identifier";
import { ID_KINDS } from "@/lib/identifiers";
import { cn } from "@/lib/utils";
import { needsYou, stateLabel } from "@/shared/task-view";
import type { TrackedTask } from "@/shared/task-types";

/** The choice "a new task" beside the unfinished tasks of a conversation. */
export const NEW_TASK = "new";

const chip = "inline-flex max-w-full items-center rounded-full border font-mono text-[11px] font-medium transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50";
const chosen = "border-brand bg-brand-soft text-brand-text";

/** Which task the next message goes to. Native radio buttons, so the arrow keys work. */
export function ReplyTargetPicker({ tasks, value, newTask, onChange }: {
  tasks: TrackedTask[]; value: string;
  /** This person may start a new task in the conversation. */
  newTask: boolean;
  onChange: (target: string) => void;
}) {
  if (tasks.length === 0) return null;
  const radio = (target: string) => (
    <input type="radio" name="reply-target" className="sr-only" checked={value === target} onChange={() => onChange(target)} />
  );
  return (
    <fieldset className="relative flex flex-wrap items-center gap-1.5 px-4 pt-2.5 md:px-6">
      <legend className="sr-only">Send to</legend>
      <span className="label-mono mr-0.5" aria-hidden>Send to</span>
      {tasks.map((task) => (
        <span key={task.taskId} className={cn(chip, value === task.taskId ? chosen : needsYou(task.state) ? "border-warning/60 text-warning" : "border-border text-muted-foreground hover:text-foreground")}>
          <label title={`${ID_KINDS.task.label} ${task.taskId}`} className="min-w-0 cursor-pointer truncate py-1 pr-1 pl-2.5">
            {radio(task.taskId)}
            Task {task.taskId.slice(0, 8)} · {stateLabel(task.state)}
          </label>
          <CopyIdButton value={task.taskId} label="Copy Task ID" className="mr-1 text-current" />
        </span>
      ))}
      {newTask && <label className={cn(chip, "cursor-pointer gap-1 px-2.5 py-1", value === NEW_TASK ? chosen : "border-border text-muted-foreground hover:text-foreground")}>
        {radio(NEW_TASK)}
        <Plus className="size-3" aria-hidden /> New task
      </label>}
    </fieldset>
  );
}
