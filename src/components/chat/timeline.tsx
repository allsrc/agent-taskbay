"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ChatApprovals } from "@/components/approvals/chat-approvals";
import { Ban, Braces, Brain, Check, ChevronDown, ChevronRight, Circle, CornerDownRight, Loader2, SquareCode, SquareTerminal, TriangleAlert, Wrench, X } from "lucide-react";
import { motion } from "motion/react";
import { BubblePart } from "@/components/chat/part-content";
import { AgentAvatar, StateChip } from "@/components/a2a/primitives";
import { Pill } from "@/components/patterns/status";
import { stateLabel, stateName, taskTitle, isActiveState } from "@/shared/task-view";
import type { AssembledArtifact, NormalizedPart } from "@/shared/parts";
import type { DecisionRequestView } from "@/shared/decision-types";
import type { ThreadMessage, TrackedTask } from "@/shared/task-types";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { PartRenderer } from "@/components/PartRenderer";
import { ContentViewer } from "@/components/content-viewer";
import { Clamp } from "@/components/long-content";
import { cn } from "@/lib/utils";
import { StructuredForm } from "@/components/chat/structured-form";
import { formFromPart, type FormDefinition, type FormSubmission } from "@/shared/structured-form";
import { isA2uiPart } from "@/shared/a2ui";
import { Identifier } from "@/components/patterns/identifier";
import { isReasoningPart, isToolPart, quickReplies, statusAuthor } from "@/lib/chat-activity";
import { callNames, describeData, type DataKind, type DataSummary } from "@/lib/data-part";

const enter = { initial: { opacity: 0, y: 8 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.2, ease: "easeOut" as const } };

/** Who wrote a message. `agentId` is set for the agent, `approvalId` for a text that someone approved. */
export interface Speaker { name: string; agentId?: string; approvalId?: string }
export const YOU: Speaker = { name: "You" };

/** The person a message came from. "You" is only the person looking at it; a message that Taskbay cannot link to anyone says so. */
export function personOf(message: Pick<ThreadMessage, "sender">, viewerId: string | undefined): Speaker {
  const { sender } = message;
  if (!sender) return { name: "Unknown sender" };
  return { name: sender.userId !== null && sender.userId === viewerId ? YOU.name : sender.name, approvalId: sender.approvalId };
}

/** Says who is speaking. Shown when the sender changes, so a run of messages from one sender carries one label. */
export function SenderLabel({ speaker: { name, agentId, approvalId } }: { speaker: Speaker }) {
  return agentId === undefined ? (
    <span className="-mb-2 max-w-full self-end truncate pr-1 text-xs font-medium text-muted-foreground">
      {name}{approvalId && <> · <Link href={`/approvals/${approvalId}` as Route} className="underline underline-offset-2 hover:text-foreground">by approval</Link></>}
    </span>
  ) : (
    <span className="-mb-2 flex items-center gap-1.5 self-start pl-0.5 text-xs font-medium text-muted-foreground">
      <AgentAvatar name={name} id={agentId} size="xs" />
      {name}
    </span>
  );
}

/** `notSent` marks a message whose send failed: it stays on screen, dimmed, so the person can see what to retry. */
export function UserBubble({ message, notSent, form }: {
  message: ThreadMessage; notSent?: boolean;
  /** The form this message answers, for the names of its fields. */
  form?: FormDefinition;
}) {
  return (
    <motion.div {...enter} className={`bg-brand-soft text-foreground border-brand/15 min-w-0 max-w-[92%] sm:max-w-[82%] self-end rounded-2xl rounded-br-sm border px-3.5 py-2.5 text-sm leading-relaxed${notSent ? " border-dashed opacity-70" : ""}`}>
      <div className="flex flex-col gap-3">
        {message.parts.map((part, index) => (
          <BubblePart key={index} part={part} onUser form={form} />
        ))}
      </div>
      {notSent && <p className="text-muted-foreground mt-1.5 text-xs">Not sent</p>}
    </motion.div>
  );
}

export function AgentBubble({
  message,
  taskState,
  onReply,
  extensions = [],
  onSubmitForm,
  answered = false,
  a2ui = false,
  locked = false,
}: {
  message: ThreadMessage;
  /** State of the task this message belongs to; drives the amber / purple prompt styling. */
  taskState?: string;
  onReply?: (text: string) => void;
  /** Extension URIs the agent advertises; a structured form renders only when it opted in. */
  extensions?: readonly string[];
  onSubmitForm?: (submission: FormSubmission) => void | Promise<void>;
  /** The question was already answered or an answer is on its way, so a form is shown in words and the options cannot be pressed. */
  answered?: boolean;
  /** Nothing can be sent now, for example while an approval is open: the form and the options are shown but cannot be used. */
  locked?: boolean;
  /** The agent advertises A2UI: its interface parts render as surfaces, so the bubble only notes them. */
  a2ui?: boolean;
}) {
  const state = taskState ? stateName(taskState) : "";
  const prompt = message.fromStatus && (state === "INPUT_REQUIRED" || state === "AUTH_REQUIRED") ? state : null;
  const options = prompt === "INPUT_REQUIRED" ? quickReplies(message) : [];
  // Unrecognized or unadvertised forms stay ordinary data parts, so the generic composer remains the fallback.
  const formPart = prompt === "INPUT_REQUIRED" && !answered && onSubmitForm
    ? message.parts.map((part) => ({ part, form: formFromPart(part, extensions) })).find((entry) => entry.form)
    : undefined;
  return (
    <motion.div
      {...enter}
      className={cn(
        "bg-popover flex max-w-[92%] sm:max-w-[82%] flex-col gap-2.5 self-start rounded-2xl rounded-bl-sm border px-3.5 py-2.5 text-sm leading-relaxed",
        prompt === "INPUT_REQUIRED" ? "border-warning" : prompt === "AUTH_REQUIRED" ? "border-info" : "border-border",
      )}
    >
      {prompt && <span><Pill tone={prompt === "INPUT_REQUIRED" ? "warning" : "info"} dot>{stateLabel(prompt)}</Pill></span>}
      {message.parts.some(isReasoningPart) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">Reasoning</summary>
          <div className="mt-1"><ReasoningText text={message.parts.filter(isReasoningPart).map((part) => String(part.value)).join("\n")} /></div>
        </details>
      )}
      <div className="flex flex-col gap-3">
        {message.parts
          .filter((part) => !isReasoningPart(part))
          // The options list is shown as buttons below; don't echo it as raw JSON too.
          .filter((part) => !(options.length > 0 && part.kind === "data") && part !== formPart?.part)
          .map((part, index) => a2ui && isA2uiPart(part)
            ? <span key={index} className="text-muted-foreground mt-1 block font-mono text-[11px]">Interface update (shown below)</span>
            : <BubblePart key={index} part={part} />)}
      </div>
      {formPart?.form && <StructuredForm form={formPart.form} disabled={locked} onSubmit={onSubmitForm!} />}
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((option, index) => (
            <Button key={`${index}-${option}`} variant="outline" disabled={locked || answered} onClick={() => onReply?.(option)} className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal">
              {option}
            </Button>
          ))}
        </div>
      )}
      {prompt === "AUTH_REQUIRED" && (
        <p className="text-muted-foreground text-xs">
          Give the agent the access it asks for, then reply here so it can go on. Taskbay cannot sign in for it or pass on a password.
        </p>
      )}
    </motion.div>
  );
}

function stepsFor(task: TrackedTask): Array<{ label: string; status: "done" | "active" | "blocked" | "failed" | "todo" }> {
  const current = stateName(task.state);
  const seen = (task.transitions ?? []).map((item) => stateName(item.state));
  const order = ["SUBMITTED", "WORKING"];
  for (const state of seen) if (!order.includes(state) && state !== "COMPLETED" && !["FAILED", "CANCELED", "REJECTED"].includes(state)) order.push(state);
  if (!order.includes(current) && !["COMPLETED", "FAILED", "CANCELED", "REJECTED"].includes(current)) order.push(current);
  const end = ["FAILED", "CANCELED", "REJECTED"].includes(current) ? current : "COMPLETED";
  order.push(end);
  const currentIndex = order.indexOf(current);
  return order.map((state, index) => {
    const label = stateLabel(state);
    if (index === currentIndex) {
      if (state === "COMPLETED") return { label, status: "done" as const };
      if (["FAILED", "CANCELED", "REJECTED"].includes(state)) return { label, status: "failed" as const };
      if (state === "INPUT_REQUIRED" || state === "AUTH_REQUIRED") return { label, status: "blocked" as const };
      return { label, status: "active" as const };
    }
    return { label, status: index < currentIndex ? ("done" as const) : ("todo" as const) };
  });
}

function useActiveDisclosure(active: boolean) {
  const [manualState, setManualState] = useState<{ active: boolean; open: boolean } | null>(null);
  const open = manualState?.active === active ? manualState.open : active;
  const onOpenChange = (nextOpen: boolean) => setManualState({ active, open: nextOpen });
  return { open, onOpenChange };
}

const DATA_ICON: Record<DataKind, typeof Wrench> = {
  "tool-call": Wrench, "tool-result": CornerDownRight, code: SquareCode, "code-result": SquareTerminal, reasoning: Brain, error: TriangleAlert, data: Braces,
};
const DATA_KIND_LABEL: Partial<Record<DataKind, string>> = { "tool-call": "call", "tool-result": "result" };

/** A collapsed row that opens to show its payload: what it is, its name, its id and a short preview. */
function StepDisclosure({ summary, busy = false, children }: { summary: DataSummary; busy?: boolean; children: React.ReactNode }) {
  const Icon = DATA_ICON[summary.kind];
  const named = summary.kind !== "data" && summary.kind !== "reasoning";
  const kindLabel = DATA_KIND_LABEL[summary.kind];
  return (
    <details className="group/step min-w-0">
      <summary className={cn(
        "flex cursor-pointer list-none items-center gap-1.5 rounded-md py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-details-marker]:hidden",
        summary.failed && "text-danger hover:text-danger",
      )}>
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className={cn("max-w-[45%] shrink-0 truncate font-medium text-foreground/80", named && "font-mono", summary.failed && "text-danger")}>{summary.title}</span>
        {kindLabel && !summary.title.toLowerCase().endsWith(kindLabel) && <span className="shrink-0">{kindLabel}</span>}
        {summary.id && (
          // Inside a summary, so a click on the ID or its copy icon must not also open or close the step.
          <span className="min-w-0 shrink" onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}>
            <Identifier kind="call" value={summary.id} head={6} />
          </span>
        )}
        {summary.preview && <span className="min-w-0 flex-1 truncate font-mono text-[11px] opacity-80" title={summary.preview}>{summary.preview}</span>}
        {busy && <Loader2 className="size-3 shrink-0 animate-spin" />}
        <ChevronRight className="ml-auto size-3.5 shrink-0 transition-transform group-open/step:rotate-90" />
      </summary>
      <div className="mt-1.5 mb-1 min-w-0">{children}</div>
    </details>
  );
}

function ReasoningText({ text }: { text: string }) {
  return <Clamp text={text} size="compact"><p className="border-l-2 pl-2.5 text-[13px] break-words whitespace-pre-wrap text-muted-foreground italic">{text}</p></Clamp>;
}

/**
 * One part of a background step. Text reads inline; reasoning stays folded; structured parts (tool calls, results,
 * code, errors or any other JSON) show a one-line summary that opens to the full payload, with a raw view.
 */
function StepPart({ part, busy = false, names }: { part: NormalizedPart; busy?: boolean; names?: ReadonlyMap<string, string> }) {
  if (isReasoningPart(part)) {
    const text = String(part.value);
    return <StepDisclosure summary={{ kind: "reasoning", title: "Reasoning", preview: text.length > 80 ? `${text.slice(0, 79)}…` : text }}><ReasoningText text={text} /></StepDisclosure>;
  }
  const structured = part.kind === "data" || isToolPart(part);
  // Text reads inline whatever it was labelled; the content viewer decides how (an agent's JSON or Markdown is formatted).
  if (!structured && part.kind === "text" && typeof part.value === "string") {
    return <div className="text-[13px] leading-relaxed text-foreground/80"><ContentViewer text={part.value} mediaType={part.mediaType} controls={false} clamp="compact" /></div>;
  }
  if (!structured) return <StepDisclosure summary={{ kind: "data", title: part.filename ?? "File", preview: part.mediaType }}><PartRenderer part={part} allowRaw /></StepDisclosure>;
  const summary = describeData(part, names);
  return (
    <StepDisclosure summary={summary} busy={busy}>
      {summary.kind === "reasoning" && summary.text ? <ReasoningText text={summary.text} /> : <PartRenderer part={part} allowRaw />}
    </StepDisclosure>
  );
}

/** A quiet, collapsible list of background steps under one heading. Open while the task runs, folded once it ends. */
function StepLog({ icon, title, active, children }: { icon: React.ReactNode; title: string; active: boolean; children: React.ReactNode }) {
  const disclosure = useActiveDisclosure(active);
  return (
    <Collapsible open={disclosure.open} onOpenChange={disclosure.onOpenChange} className="w-full max-w-[560px] rounded-xl border bg-sunken/60">
      <CollapsibleTrigger className="group/log flex w-full items-center gap-2 rounded-xl px-3.5 py-2.5 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        {icon}
        <span className="flex-1 font-medium">{title}</span>
        <ChevronDown className="size-4 transition-transform group-data-panel-open/log:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="relative flex flex-col gap-2.5 border-t px-3.5 py-3">{children}</ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

function Step({ author, children }: { author?: string | null; children: React.ReactNode }) {
  return (
    <li className="flex min-w-0 gap-2.5">
      <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-border-strong" aria-hidden />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {author && <span className="font-mono text-[11px] text-muted-foreground">{author}</span>}
        {children}
      </div>
    </li>
  );
}

/**
 * The agent's in-between status updates, folded into one quiet log so the reply, questions and results stand out.
 * Text updates read inline; tool calls, reasoning and other structured parts open to their content.
 */
export function ProgressLog({ messages, active, agentName = "Agent" }: { messages: ThreadMessage[]; active: boolean; agentName?: string }) {
  const count = `${messages.length} ${messages.length === 1 ? "update" : "updates"}`;
  const names = callNames(messages.flatMap((message) => message.parts));
  return (
    <StepLog active={active} title={`${active ? "Working" : "Progress"} · ${count}`}
      icon={active ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}>
      {messages.map((message) => (
        <Step key={message.id} author={statusAuthor(message, agentName)}>
          {message.parts.length === 0 ? <span className="text-[13px] text-muted-foreground">Update</span>
            : message.parts.map((part, index) => <StepPart key={part.id ?? index} part={part} names={names} />)}
        </Step>
      ))}
    </StepLog>
  );
}

/**
 * Tool calls, results and reasoning the agent returned outside status updates. They are background work, so they fold
 * into one quiet log, newest last, and each entry opens to show its content.
 */
export function ActivityLog({ artifacts, messages = [], active }: { artifacts: AssembledArtifact[]; messages?: ThreadMessage[]; active: boolean }) {
  const entries = [
    ...messages.map((message) => ({ id: `message:${message.id}`, parts: message.parts, complete: true })),
    ...artifacts.map((artifact) => ({ id: `artifact:${artifact.artifactId}`, parts: artifact.parts, complete: artifact.complete })),
  ];
  const names = callNames(entries.flatMap((entry) => entry.parts));
  return (
    <StepLog active={active} title={`Activity · ${entries.length} step${entries.length === 1 ? "" : "s"}`} icon={<Wrench className="size-3.5" />}>
      {entries.map((entry) => (
        <Step key={entry.id}>
          {entry.parts.map((part, index) => <StepPart key={`${entry.id}-${index}`} part={part} busy={!entry.complete} names={names} />)}
        </Step>
      ))}
    </StepLog>
  );
}

export function TaskCard({ task, approvals, onDecided, onCancel }: {
  task: TrackedTask;
  /** The open approvals of this task. */
  approvals: DecisionRequestView[];
  onDecided: () => void;
  /** Left out for someone who may only read. */
  onCancel?: () => void;
}) {
  const state = stateName(task.state);
  const card = useRef<HTMLElement>(null);
  return (
    <motion.section
      ref={card}
      tabIndex={-1}
      id={`task-${task.taskId}`}
      {...enter}
      className="bg-card border-border focus-visible:ring-ring/50 flex w-full max-w-[560px] scroll-mt-16 outline-none focus-visible:ring-3 flex-col gap-2.5 rounded-xl border p-3.5"
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <h2 className="min-w-0 flex-1 truncate font-heading text-[15px] font-semibold">{taskTitle(task, 48)}</h2>
        <StateChip state={task.state} />
      </div>
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          <Identifier kind="task" value={task.taskId} head={8} />
          {task.contextId ? <Identifier kind="context" value={task.contextId} head={8} /> : <span title="This task has no context ID">No context ID</span>}
        </span>
        {onCancel && isActiveState(task.state) && (
          <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={onCancel}>
            <Ban /> Cancel
          </Button>
        )}
      </div>
      <ol className="flex flex-col gap-1.5">
        {stepsFor(task).map((step) => (
          <li
            key={step.label}
            className={cn(
              "flex items-center gap-2.5 text-sm",
              step.status === "done" && "text-success",
              step.status === "active" && "text-brand-text",
              step.status === "blocked" && (state === "AUTH_REQUIRED" ? "text-info" : "text-warning"),
              step.status === "failed" && "text-danger",
              step.status === "todo" && "text-muted-foreground",
            )}
          >
            <span className={cn("flex w-4 justify-center", step.status === "active" && "animate-pulse-soft")}>
              {step.status === "done" ? <Check className="size-3.5" /> : step.status === "failed" ? <X className="size-3.5" /> : step.status === "blocked" ? <span className="font-mono">!</span> : step.status === "active" ? <span className="text-[10px]">●</span> : <Circle className="size-3" />}
            </span>
            <span>{step.label}</span>
          </li>
        ))}
      </ol>
      {isActiveState(task.state) && <ChatApprovals requests={approvals} onDecided={onDecided} onApproved={() => card.current?.focus()} />}
    </motion.section>
  );
}

/**
 * The outcome of a task, set apart from the conversation. A text result reads like prose (formatted when it is Markdown);
 * other parts render as tables, trees, media or downloads.
 */
export function ArtifactCard({ artifact }: { artifact: AssembledArtifact }) {
  const textParts = artifact.parts.filter((part) => part.kind === "text");
  const otherParts = artifact.parts.filter((part) => part.kind !== "text");
  const title = artifact.name && artifact.name !== artifact.artifactId ? artifact.name : null;
  return (
    <motion.section {...enter} className="flex w-full flex-col gap-3 rounded-2xl border border-brand/30 bg-card p-4 shadow-elevated">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone="brand">Result</Pill>
        {title ? <h2 className="min-w-0 flex-1 truncate font-heading text-[15px] font-semibold">{title}</h2> : <span className="flex-1" />}
        <StateChip state={artifact.complete ? "COMPLETED" : "WORKING"} />
      </div>
      {artifact.description && <p className="text-muted-foreground -mt-1 text-xs">{artifact.description}</p>}
      {textParts.length > 0 && (
        <div className="flex flex-col gap-3 text-sm leading-relaxed">
          {textParts.map((part, index) => <ContentViewer key={part.id ?? index} text={String(part.value)} mediaType={part.mediaType} streaming={!artifact.complete && index === textParts.length - 1} />)}
        </div>
      )}
      {!artifact.complete && textParts.length === 0 && (
        <div className="text-muted-foreground flex items-center gap-2 text-xs">
          <Loader2 className="size-3.5 animate-spin" /> Streaming…
        </div>
      )}
      {otherParts.map((part, index) => (
        <PartRenderer key={`${artifact.artifactId}-${index}`} part={part} />
      ))}
    </motion.section>
  );
}
