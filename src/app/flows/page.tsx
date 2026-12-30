"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowRight, MessageSquare, Workflow } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { EmptyState, StateChip } from "@/components/a2a/primitives";
import { Page, PageMessage } from "@/components/console/page";
import { Identifier } from "@/components/patterns/identifier";
import { cardSurface } from "@/components/patterns/card-surface";
import { FilterChips } from "@/components/patterns/filter-chips";
import { Panel } from "@/components/patterns/layout";
import { Eyebrow } from "@/components/patterns/status";
import { buttonVariants } from "@/components/ui/button";
import { groupConversations } from "@/lib/conversations";
import { referencesOf, taskTitle } from "@/shared/task-view";
import { useTaskStore } from "@/store/task-store";
import type { TrackedTask } from "@/shared/task-types";
import { cn } from "@/lib/utils";

function TaskNode({ task, accent, refs }: { task: TrackedTask; accent?: "brand"; /** The titles of the tasks this one builds on. */ refs?: string[] }) {
  return (
    <Link
      href={(task.localId ? `/tasks/${task.localId}` : "/tasks") as Route}
      className={cn(cardSurface, "flex h-full flex-col gap-1.5 p-4", accent === "brand" && "border-brand/50")}
    >
      <div className="flex flex-wrap items-start gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{taskTitle(task, 40)}</span>
        <StateChip state={task.state} />
      </div>
      <span className="font-mono text-[11px] text-muted-foreground">Task {task.taskId.slice(0, 8)} · {task.agentName}</span>
      {refs && refs.length > 0 && (
        <div className="mt-2 space-y-1.5">
          <Eyebrow>Builds on</Eyebrow>
          <ul className="space-y-0.5 text-xs text-muted-foreground">{refs.map((title, index) => <li key={index} className="truncate">{title}</li>)}</ul>
        </div>
      )}
    </Link>
  );
}

const TITLE = "How tasks connect";
const DESCRIPTION = "The tasks of one conversation, with an arrow from the earlier tasks to the ones that build on them.";

export default function FlowsPage() {
  const tasks = useTaskStore(useShallow((state) => Object.values(state.tasks)));
  const conversations = useMemo(
    () => groupConversations(tasks).filter((conversation) => conversation.tasks.some((task) => task.kind !== "message")),
    [tasks],
  );
  const loaded = useTaskStore((state) => state.loaded);
  const [picked, setPicked] = useState<string | null>(null);
  const conversation = conversations.find((item) => item.key === picked) ?? [...conversations].sort((a, b) => b.tasks.length - a.tasks.length)[0];

  if (!loaded) return <PageMessage>Loading your tasks…</PageMessage>;

  if (!conversation) {
    return (
      <Page title={TITLE} size="wide" description={DESCRIPTION}>
        <EmptyState icon={Workflow} title="No tasks to connect yet" action={<Link href={"/chat" as Route} className={buttonVariants({ variant: "outline" })}><MessageSquare /> New chat</Link>}>
          Once an agent works on tasks in a conversation, they show up here with the links between them.
        </EmptyState>
      </Page>
    );
  }

  const contextId = conversation.tasks.find((task) => task.contextId)?.contextId;
  const real = conversation.tasks.filter((task) => task.kind !== "message");
  const titles = new Map(real.map((task) => [task.taskId, taskTitle(task, 60)]));
  const refsOf = (task: TrackedTask) => referencesOf(task).flatMap((id) => titles.get(id) ?? []);
  const dependents = real.filter((task) => refsOf(task).length > 0);
  const sources = real.filter((task) => !dependents.includes(task));
  const arrow = <div className="hidden pt-6 text-muted-foreground lg:block"><ArrowRight className="size-4" /></div>;

  return (
    <Page
      title={TITLE}
      size="wide"
      description={DESCRIPTION}
      actions={<Link href={`/chat/${conversation.key}` as Route} className={buttonVariants({ variant: "outline" })}><MessageSquare /> Open chat</Link>}
      headerChildren={
        conversations.length > 1 ? (
          <FilterChips
            label="Conversation"
            className="pt-1"
            options={conversations.map((item) => ({ value: item.key, label: item.title }))}
            value={[conversation.key]}
            onValueChange={(next) => next[0] && setPicked(next[0])}
          />
        ) : undefined
      }
    >
      {contextId && <Identifier kind="context" value={contextId} full className="mb-4" />}

      <div className="flex flex-col items-stretch gap-4 lg:flex-row">
        <Panel title="Conversation agent" className="border-brand/50 lg:flex-1 lg:self-start" bodyClassName="space-y-1">
          <div className="text-sm font-medium">{conversation.agentName}</div>
          <p className="text-sm text-muted-foreground">
            Works on every task in this conversation{dependents.length ? ". Later tasks name the ones they build on." : "."}
          </p>
        </Panel>
        {arrow}
        <div className={cn("flex flex-col gap-4", dependents.length ? "lg:flex-[1.4]" : "lg:flex-[2.4]")}>
          {sources.map((task) => <TaskNode key={task.taskId} task={task} />)}
        </div>
        {dependents.length > 0 && (
          <>
            {arrow}
            <div className="flex flex-col gap-4 lg:flex-[1.4]">
              {dependents.map((task) => <TaskNode key={task.taskId} task={task} accent="brand" refs={refsOf(task)} />)}
            </div>
          </>
        )}
      </div>
    </Page>
  );
}
