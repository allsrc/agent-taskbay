"use client";

import { Plus } from "lucide-react";
import { ID_KINDS } from "@/lib/identifiers";
import { cn } from "@/lib/utils";
import { needsYou, stateLabel, taskTitle } from "@/shared/task-view";
import type { TrackedTask } from "@/shared/task-types";

/** The choice "a new task" beside the unfinished tasks of a conversation. */
export const NEW_TASK = "new";

const chip = "relative inline-flex max-w-full shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50 has-focus-visible:ring-inset";
const chosen = "border-brand bg-brand-soft text-brand-text";
const idle = "border-border text-muted-foreground hover:text-foreground";

/** Which task the next message goes to, the newest first. Native radio buttons, so the arrow keys work. On a phone the row scrolls. */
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
    <fieldset className="min-w-0">
      <legend className="sr-only">Send to</legend>
      <div className="relative flex items-center gap-1.5 overflow-x-auto px-4 pt-2.5 scrollbar-none max-md:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-md:pr-8 md:flex-wrap md:px-6">
        <span className="label-mono mr-0.5 shrink-0" aria-hidden>Send to</span>
        {[...tasks].reverse().map((task) => (
          <label key={task.taskId} title={`${ID_KINDS.task.label} ${task.taskId}`} className={cn(chip, value === task.taskId ? chosen : needsYou(task.state) ? "border-warning/60 text-warning" : idle)}>
            {radio(task.taskId)}
            <span className="truncate">{taskTitle(task, 32)} · {stateLabel(task.state)}</span>
          </label>
        ))}
        {newTask && <label className={cn(chip, value === NEW_TASK ? chosen : idle)}>
          {radio(NEW_TASK)}
          <Plus className="size-3" aria-hidden /> New task
        </label>}
      </div>
    </fieldset>
  );
}
