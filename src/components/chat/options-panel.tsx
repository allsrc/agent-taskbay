"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { taskTitle } from "@/shared/task-view";
import type { TrackedTask } from "@/shared/task-types";

const OUTPUT_CHOICES = ["text/plain", "text/markdown", "application/json", "application/pdf"];

export interface OptionsPanelProps {
  returnImmediately: boolean;
  onReturnImmediately: (value: boolean) => void;
  historyLength: string;
  onHistoryLength: (value: string) => void;
  outputModes: string[];
  declaredOutputModes: string[];
  onOutputModes: (modes: string[]) => void;
  tasks: Array<Pick<TrackedTask, "taskId" | "title" | "messages">>;
  refIds: string[];
  onRefIds: (ids: string[]) => void;
  /** Present when the agent's card declares more than one tenant. A conversation keeps the tenant it started with. */
  tenant?: { options: string[]; value: string; onChange: (tenant: string) => void; locked: boolean };
}

/** What a setting does, and its name in the protocol for people who match it to the wire panel. */
const Name = ({ label, field }: { label: string; field: string }) => <span className="block text-xs font-semibold">{label} <span className="text-muted-foreground font-mono font-normal">{field}</span></span>;

/** Per-request `SendMessageConfiguration`, applied to the next message only. */
export function OptionsPanel(props: OptionsPanelProps) {
  const chip = (on: boolean) =>
    cn("rounded-md border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50", on ? "border-brand bg-brand-soft text-foreground" : "border-border text-muted-foreground");
  return (
    <div className="flex flex-col gap-5">
      <label className="flex items-start gap-3">
        <Switch checked={props.returnImmediately} onCheckedChange={props.onReturnImmediately} aria-label="Return immediately" className="mt-0.5" />
        <span>
          <Name label="Return immediately" field="returnImmediately" />
          <span className="text-muted-foreground block text-xs">Get the task back as soon as it is created, not when it is done. Taskbay then follows it.</span>
        </span>
      </label>

      <label className="flex flex-col gap-1.5">
        <Name label="History length" field="historyLength" />
        <Input value={props.historyLength} onChange={(event) => props.onHistoryLength(event.target.value)} placeholder="No limit" inputMode="numeric" className="h-8 w-40 font-mono text-xs" />
      </label>

      <div className="flex flex-col gap-1.5">
        <Name label="Accepted answers" field="acceptedOutputModes" />
        <div className="flex flex-wrap gap-1.5">
          {OUTPUT_CHOICES.map((mime) => {
            const on = props.outputModes.includes(mime);
            return (
              <button
                key={mime}
                type="button"
                aria-pressed={on}
                onClick={() => props.onOutputModes(on ? props.outputModes.filter((item) => item !== mime) : [...props.outputModes, mime])}
                className={chip(on)}
              >
                {mime}
                {props.declaredOutputModes.includes(mime) && <span className="text-brand-text"> ★</span>}
              </button>
            );
          })}
        </div>
        <span className="text-muted-foreground text-xs">★ is declared by the agent&apos;s card.</span>
      </div>

      {props.tenant && (
        <label className="flex flex-col gap-1.5">
          <Name label="Tenant" field="tenant" />
          <NativeSelect value={props.tenant.value} disabled={props.tenant.locked} onChange={(event) => props.tenant?.onChange(event.target.value)} aria-label="Tenant" className="w-56 font-mono text-xs">
            {[...new Set([props.tenant.value, ...props.tenant.options])].map((name) => <option key={name} value={name}>{name || "(default)"}</option>)}
          </NativeSelect>
          <span className="text-muted-foreground text-xs">
            {props.tenant.locked ? "This conversation keeps the tenant it started with." : "The agent offers several tenants. This applies to a new conversation."}
          </span>
        </label>
      )}

      {props.tasks.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Name label="Build on earlier tasks" field="referenceTaskIds" />
          <div className="flex flex-wrap gap-1.5">
            {props.tasks.map((task) => {
              const on = props.refIds.includes(task.taskId);
              return (
                <button
                  key={task.taskId}
                  type="button"
                  aria-pressed={on}
                  onClick={() => props.onRefIds(on ? props.refIds.filter((id) => id !== task.taskId) : [...props.refIds, task.taskId])}
                  className={cn(chip(on), "max-w-full truncate font-sans")}
                  title={`Task ID ${task.taskId}`}
                >
                  {taskTitle(task, 40)}
                </button>
              );
            })}
          </div>
          <span className="text-muted-foreground text-xs">Tell the agent which earlier tasks this message builds on.</span>
        </div>
      )}
    </div>
  );
}
