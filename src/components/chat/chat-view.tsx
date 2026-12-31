"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { SlidersHorizontal, SquarePen } from "lucide-react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { AgentAvatar } from "@/components/a2a/primitives";
import { CommandError, canResend } from "@/components/a2a/command-error";
import { accessNeeded, agentProblem } from "@/components/agents/agent-status";
import { RequestApprovalDialog } from "@/components/approvals/request-approval-dialog";
import { AGENT_HISTORY_NOTE, AgentHistoryDivider, LoadAgentHistoryButton, splitAgentHistory } from "@/components/chat/agent-history";
import { DiscoveredMarker } from "@/components/chat/discovered-marker";
import { SteeringChip } from "@/components/chat/steering-chip";
import { RestartDialog } from "@/components/chat/restart-dialog";
import { CancelTasksDialog } from "@/components/tasks/cancel-tasks-dialog";
import { cancelOverHttp, initialRestart, outgoingFromParts, restartMessageId, restoreRestartAttachments, runRestart, type RestartProgress } from "@/lib/restart-task";
import { Pill } from "@/components/patterns/status";
import { failureFromError, type CommandFailure } from "@/lib/command-failure";
import { Composer } from "@/components/chat/composer";
import { ComposerLocked } from "@/components/chat/composer-lock";
import { composerState, restartHeld } from "@/components/chat/composer-state";
import { answeredForm } from "@/components/chat/part-content";
import { NEW_TASK, ReplyTargetPicker } from "@/components/chat/reply-target-picker";
import { useConversationApprovals } from "@/components/chat/use-conversation-approvals";
import { useLastApproval } from "@/components/approvals/use-last-approval";
import { useServerResource } from "@/lib/use-server-resource";
import type { DecisionRequestView } from "@/shared/decision-types";
import { StructuredForm } from "@/components/chat/structured-form";
import { startFormFromCard } from "@/shared/structured-form";
import { A2uiSurfaces } from "@/components/a2ui/surface";
import { A2UI_EXTENSION_URI, a2uiClientMetadata, surfacesFromParts } from "@/shared/a2ui";
import { isActivityArtifact, planMessages, settleArtifacts } from "@/lib/chat-activity";
import { ActivityLog, AgentBubble, ArtifactCard, ProgressLog, SenderLabel, TaskCard, UserBubble, YOU, personOf, type Speaker } from "@/components/chat/timeline";
import { SideRail, type RailTab } from "@/components/chat/side-rail";
import { useStickToBottom } from "@/components/chat/use-stick-to-bottom";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { useSession } from "@/components/session-context";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { conversationKey, findConversation, groupConversations, isOpenTask, shouldAdoptConversationKey } from "@/lib/conversations";
import type { OutgoingPart } from "@/lib/message-parts";
import { apiFetch } from "@/lib/api-fetch";
import { isNavigating } from "@/lib/pending-navigation";
import { wireEvent, type WireEntry } from "@/lib/wire-sequence";
import { agentStatus } from "@/shared/agent-status";
import { defaultReturnImmediately } from "@/shared/agent-card";
import { runSend, userThreadMessage } from "@/lib/run-message";
import { normalizeParts } from "@/shared/content";
import type { DurableTaskView, SteeringEntry, SendConfig, ThreadMessage, TrackedTask } from "@/shared/task-types";
import { isActiveState, needsYou, stateLabel, taskTitle } from "@/shared/task-view";
import { advertisedName, useAgentStore } from "@/store/agent-store";
import { useSettingsStore } from "@/store/settings-store";
import { useTaskStore } from "@/store/task-store";
import { Identifier } from "@/components/patterns/identifier";
import { useIsWide } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

/** A message can be restarted while its task has not finished. */
const canRestart = (task: TrackedTask) => task.kind !== "message" && isOpenTask(task);

/** What only a task's detail says: what happened to the messages sent while it worked, and whether this person may send to it. */
interface TaskFacts { steering: SteeringEntry[]; canOperate?: boolean }
/** A failed read changes nothing on screen: the server still judges every message. */
const readFacts = (localId: string, signal?: AbortSignal) =>
  apiFetch<{ task?: DurableTaskView }>(`/api/tasks/${localId}`, { signal }).then(({ task }): TaskFacts => ({ steering: task?.steering ?? [], canOperate: task?.canOperate }), () => undefined);

/** Why a restart would end with its task canceled and no new one, or undefined. */
const restartHeldBy = (...[block, task]: Parameters<typeof restartHeld>) => (!restartHeld(block, task) ? undefined
  : block?.kind === "approval_unknown" ? "The agent's last answer here was lost." : "Another task here waits for an approval.");
/** `held`: why the new task would be refused after this one was canceled. */
function RestartButton({ held, onClick }: { held?: string; onClick: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-2">
      {held && <span className="text-muted-foreground text-xs">{held}</span>}
      <Button variant="ghost" size="xs" disabled={Boolean(held)} onClick={onClick}>Stop and restart with this</Button>
    </div>
  );
}

export function ChatView({ conversationKey: initialKey, agentId: initialAgentId, onAdopt }: {
  conversationKey?: string; agentId?: string;
  /** A new chat became the conversation with this key. */
  onAdopt?: (key: string) => void;
}) {
  const router = useRouter();
  const viewerId = useSession().userId;
  const [selectedSkill, setSelectedSkill] = useState("");
  const [key, setKey] = useState(initialKey);
  const allTasks = useTaskStore(useShallow((state) => Object.values(state.tasks)));
  const upsertTask = useTaskStore((state) => state.upsertTask);
  const conversation = useMemo(() => (key ? findConversation(groupConversations(allTasks), key) : undefined), [allTasks, key]);
  const tasks = useMemo(() => conversation?.tasks ?? [], [conversation]);
  const agentId = conversation?.agentId ?? initialAgentId ?? "";
  const agent = useAgentStore((state) => state.agents.find((item) => item.id === agentId));
  const view = agent?.view;
  // A new conversation sends the tenant the person chose, else the card's only or default tenant; an existing one keeps its own.
  // The effective tenant is sent and stored, so Taskbay's identity for the task matches the agent's.
  const [tenantChoice, setTenantChoice] = useState<{ agentId: string; tenant: string } | null>(null);
  const tenantOptions = agent?.connection?.tenants ?? [];
  const newConversation = tasks.length === 0;
  const chosenTenant = tenantChoice?.agentId === agentId && tenantOptions.includes(tenantChoice.tenant) ? tenantChoice.tenant : undefined;
  const sendTenant = newConversation ? chosenTenant ?? agent?.connection?.tenant ?? "" : tasks[0]?.tenant;
  const agentsStatus = useAgentStore((state) => state.status);
  // Any task names the conversation. The oldest never changes, so the answer stays while new tasks arrive.
  const { approvals, refresh: refreshApprovals } = useConversationApprovals(tasks[0]?.localId);
  const [proposeFor, setProposeFor] = useState<string | null>(null);
  const settings = useSettingsStore();

  const wide = useIsWide();
  const [railOpen, setRailOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [railTab, setRailTab] = useState<RailTab>("sequence");
  const [returnImmediatelyOverride, setReturnImmediatelyOverride] = useState<boolean | null>(null);
  const returnImmediately = returnImmediatelyOverride ?? defaultReturnImmediately(settings.returnImmediately, Boolean(view?.streaming));
  const [historyLength, setHistoryLength] = useState(settings.historyLength);
  const [outOverride, setOutOverride] = useState<string[] | null>(null);
  const [refIds, setRefIds] = useState<string[]>([]);
  const [override, setOverride] = useState<string | null>(null);
  // `task`: the one the message goes to, which need not be the one chosen in the picker.
  const [pending, setPending] = useState<{ message: ThreadMessage; task?: TrackedTask } | null>(null);
  const [sending, setSending] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [error, setError] = useState<CommandFailure | null>(null);
  // The message whose send just failed, kept on screen so it is not lost, with what is needed to send it again.
  const [failedSend, setFailedSend] = useState<{ message: ThreadMessage; parts: OutgoingPart[]; task?: TrackedTask } | null>(null);
  const [renderedAt] = useState(() => Date.now());
  // What the person last tried to send, so a finished task can be replaced by a new one in the same conversation.
  const [lastSend, setLastSend] = useState<OutgoingPart[] | null>(null);
  // By task. Read from the task's detail: list rows and snapshots do not carry it.
  const [facts, setFacts] = useState<Record<string, TaskFacts>>({});
  // "Stop and restart with this instruction" in progress: which message, and how far the two steps got.
  const [restart, setRestart] = useState<{ task: TrackedTask; messageId: string; startMessageId?: string; parts: OutgoingPart[]; progress: RestartProgress; attempt: number } | null>(null);
  const restartInFlight = useRef(false);
  const [wire, setWire] = useState<WireEntry[]>([]);
  const [seed, setSeed] = useState<{ id: number; text: string } | undefined>();
  const wireId = useRef(0);
  const scroller = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const composerBar = useRef<HTMLDivElement>(null);
  const messageBox = useRef<HTMLDivElement>(null);
  const shownNow = useRef(false);
  useEffect(() => {
    shownNow.current = true;
    return () => { shownNow.current = false; };
  }, []);

  const outputModes = outOverride ?? (view?.outputModes.length ? view.outputModes : settings.acceptedOutputModes);
  const agentGone = !agent && agentsStatus === "ready";
  const mayOperate = !agentGone && agent?.canOperate !== false;
  // Someone who may not operate the whole agent names a skill with every new task, one of those the server lists.
  const skillChoices = agent?.operableSkills?.map((id) => ({ id, name: view?.skills.find((skill) => skill.id === id)?.name ?? id }));
  const skillChoice = skillChoices?.find((skill) => skill.id === selectedSkill)?.id ?? skillChoices?.[0]?.id;
  // Operating one skill of the agent is enough for the agent's own `canOperate`, so each task is judged by what the server says about
  // its skill. A person refused for one of them does not operate the whole agent, and then a new task cannot join this conversation.
  const refusedSkills = new Set(tasks.filter((task) => facts[task.localId ?? ""]?.canOperate === false).map((task) => task.skillId ?? ""));
  const mayOperateOn = (task: TrackedTask) => mayOperate && !refusedSkills.has(task.skillId ?? "");
  const mayStartHere = refusedSkills.size === 0;
  const openTasks = tasks.filter((task) => isOpenTask(task) && mayOperateOn(task));
  const defaultTarget =
    [...openTasks].reverse().find((task) => needsYou(task.state))?.taskId ??
    openTasks.at(-1)?.taskId ??
    NEW_TASK;
  const target = override && ((override === NEW_TASK && mayStartHere) || openTasks.some((task) => task.taskId === override)) ? override : defaultTarget;
  const targetTask = openTasks.find((task) => task.taskId === target);
  // An approval of this task that is closed: the box says what became of it, so nobody answers a second time unknowingly.
  const settled = targetTask?.localId && needsYou(targetTask.state) && approvals && !approvals.block ? targetTask.localId : undefined;
  const last = useLastApproval(settled && targetTask?.state, useServerResource<{ decisions: DecisionRequestView[] }>(settled ? `/api/decisions?taskId=${encodeURIComponent(settled)}` : null));
  const extensions = view?.extensions ?? [];
  const a2uiOn = extensions.includes(A2UI_EXTENSION_URI);
  const composer = composerState({
    // A list that could not be loaded says nothing about the agent, so the server decides.
    agent: agent ? agentStatus(agent) : agentGone ? "gone" : agentsStatus === "error" ? "unreachable" : "checking",
    canOperate: mayStartHere || openTasks.length > 0 ? agent?.canOperate : false, approvals, last, target: targetTask, extensions, a2ui: a2uiOn,
  });
  const locked = composer.mode === "locked";

  const liveTask = [...tasks].reverse().find((task) => task.kind !== "message");
  const headerState = liveTask ? stateLabel(liveTask.state) : tasks.length ? "Message" : null;

  // Follow new content while you are at the bottom, however it grows; scrolling up to read pauses it.
  const { follow } = useStickToBottom({ scroller, watch: [column, composerBar] });

  const showFacts = useCallback((localId: string, read: TaskFacts | undefined) => {
    if (read) setFacts((current) => ({ ...current, [localId]: read }));
  }, []);
  // Read again whenever a task of this conversation changes: the agent may have answered since. A direct message has nothing to steer,
  // so it is read only when no earlier entry tells whether this person may use its skill.
  const taskVersions = tasks.filter((task, index) => task.localId && (task.kind !== "message" || tasks.findIndex((other) => other.skillId === task.skillId) === index)).map((task) => `${task.localId}:${(task as { version?: number }).version ?? ""}:${task.state}`).join("|");
  useEffect(() => {
    const controller = new AbortController();
    for (const entry of taskVersions ? taskVersions.split("|") : []) {
      const localId = entry.split(":")[0];
      void readFacts(localId, controller.signal).then((read) => showFacts(localId, read));
    }
    return () => controller.abort();
  }, [taskVersions, agent?.canOperate, showFacts]);

  const pushWire = (dir: WireEntry["dir"], kind: string, json: unknown) =>
    setWire((entries) => [...entries.slice(-199), { id: wireId.current++, at: Date.now(), dir, kind, json }]);

  /** Opens the side rail (or the sheet on small screens) on `tab`; a second press on the open tab closes it. */
  const showRail = (tab: RailTab) => {
    if (wide) {
      setRailOpen(railOpen && railTab === tab ? false : true);
      setRailTab(tab);
    } else {
      setRailTab(tab);
      setSheetOpen(true);
    }
  };
  const railVisible = wide ? railOpen : sheetOpen;

  function cancelTask(task: TrackedTask) {
    if (task.localId) setCancelTarget(task.localId);
    else setError({ message: "The task has not been stored yet. Wait for it to appear, then try canceling again." });
  }

  /**
   * Continues the chosen open task (same `taskId`), or sends within this
   * `contextId` without a `taskId`; the agent then answers with a Message or
   * opens a new Task, and both land in this conversation.
   */
  async function send(parts: OutgoingPart[], forTask?: TrackedTask, options?: { forceNew?: boolean; restartOf?: TrackedTask; messageId?: string; rethrow?: boolean }) {
    const effectiveTarget = options?.forceNew ? undefined : forTask ?? targetTask;
    setLastSend(parts);
    // The card decides which extensions a message activates, so nothing is sent before it is known. A restart began while the box was
    // open or its own task held it, and that task is finished by now.
    if (sending || !agentId || (!options?.restartOf && (composer.mode !== "open" || restartInFlight.current))) {
      if (options?.rethrow) throw new Error("Taskbay is still sending another message. Try again in a moment.");
      return;
    }
    // A restart starts a new task but keeps the old one's skill and context.
    const like = options?.restartOf ?? effectiveTarget;
    const skillId = like ? like.skillId : skillChoice;
    const contextId = options?.restartOf?.contextId ?? (skillChoices ? effectiveTarget?.contextId : tasks.find((task) => task.contextId)?.contextId);
    const config: SendConfig = {
      returnImmediately,
      acceptedOutputModes: outputModes,
      referenceTaskIds: options?.restartOf ? [options.restartOf.taskId] : refIds.length ? refIds : undefined,
      extensions: [...new Set([...settings.extensions.filter((item) => item.enabled).map((item) => item.uri), ...(a2uiOn ? [A2UI_EXTENSION_URI] : [])])],
      // An agent that advertises A2UI learns which catalog this console renders on every message (extension spec).
      ...(a2uiOn ? { metadata: a2uiClientMetadata() } : {}),
    };
    if (historyLength.trim() && Number.isInteger(Number(historyLength)) && Number(historyLength) >= 0) config.historyLength = Number(historyLength);

    setSending(true);
    setError(null);
    setFailedSend(null);
    follow();
    const userMessage = { ...userThreadMessage(parts, { contextId, taskId: effectiveTarget?.taskId }, config), ...(options?.messageId ? { id: options.messageId } : {}) };
    const base = effectiveTarget;
    setPending({ message: userMessage, task: base });
    pushWire("out", "SendMessage", {
      jsonrpc: "2.0",
      method: "SendMessage",
      params: {
        message: { messageId: userMessage.id, contextId, taskId: effectiveTarget?.taskId, role: "ROLE_USER", parts, referenceTaskIds: config.referenceTaskIds },
        configuration: { acceptedOutputModes: outputModes, returnImmediately, historyLength: config.historyLength },
      },
    });

    let landed: string | undefined;
    try {
      await runSend(
        { skillId, agentId, agentName: view?.name ?? conversation?.agentName ?? "Agent", parts, taskId: effectiveTarget?.taskId, contextId, tenant: sendTenant, config, userMessage, base },
        {
          onUpdate: (next) => {
            const nextKey = conversationKey(next);
            const adoptConversation = shouldAdoptConversationKey(key, nextKey, landed);
            landed = nextKey;
            if (next.messages.some((message) => message.id === userMessage.id)) setPending(null);
            upsertTask(next);
            if (adoptConversation) {
              setKey(nextKey);
              // Names the conversation in the address without remounting, which keeps the wire log and the options. Not after the
              // person has moved on: it would rewrite the address of another screen, or stop the one they opened from coming.
              if (shownNow.current && !isNavigating()) {
                onAdopt?.(nextKey);
                window.history.replaceState(null, "", `/chat/${nextKey}`);
              }
            }
          },
          onRawEvent: (event) => {
            const { kind, json } = wireEvent(event);
            pushWire("in", kind, json);
          },
        },
      );
      setOverride(null);
      setRefIds([]);
    } catch (cause) {
      if (options?.rethrow) throw cause;
      setError(failureFromError(cause, "Failed to send the message."));
      refreshApprovals();
      if (!options?.restartOf) setFailedSend({ message: userMessage, parts, task: base });
    } finally {
      setSending(false);
      setPending(null);
      const sentTo = effectiveTarget?.localId;
      if (sentTo) void readFacts(sentTo).then((read) => showFacts(sentTo, read));
    }
  }

  /** The two steps of a restart. The ids derive from the message being restarted, so a second click or a reload repeats the same commands instead of creating new ones. */
  const restartSteps = (current: NonNullable<typeof restart>) => {
    let parts = current.parts;
    return {
      prepare: async () => { parts = await restoreRestartAttachments(current.parts); },
      cancel: () => {
        pushWire("out", "CancelTask", { method: "CancelTask", params: { id: current.task.taskId } });
        return cancelOverHttp(current.task, `restart-cancel-${current.messageId}-${current.attempt}`);
      },
      readState: async () => {
        const { task } = await apiFetch<{ task?: DurableTaskView }>(`/api/tasks/${current.task.localId}`);
        if (task) upsertTask(task);
        return task?.state;
      },
      start: () => send(parts, undefined, { forceNew: true, restartOf: current.task, messageId: current.startMessageId ?? restartMessageId(current.messageId), rethrow: true }),
    };
  };
  async function runRestartFrom(from: "cancel" | "start") {
    if (!restart || sending || restartInFlight.current) return;
    // An approval can open while the dialog is on screen.
    if (from === "cancel" && restartHeld(approvals?.block, restart.task)) return;
    restartInFlight.current = true;
    // A cancel that failed is tried again as a new command; one that is done is never repeated.
    const current = { ...restart,
      attempt: restart.attempt + (from === "cancel" && restart.progress.cancel.status === "failed" ? 1 : 0),
      startMessageId: restartMessageId(restart.messageId, restart.startMessageId, from === "start" ? restart.progress.start.failure : undefined),
    };
    setRestart(current);
    try {
      const result = await runRestart(restartSteps(current), from, (progress) => setRestart((now) => (now ? { ...now, progress } : now)), current.progress);
      const { localId } = current.task;
      if (localId) void readFacts(localId).then((read) => showFacts(localId, read));
      if (result.start.status === "done") toast.success("New task started");
    } finally { restartInFlight.current = false; }
  }

  if (!agentId) return null;
  const name = view?.name ?? conversation?.agentName ?? (agent ? "Unreachable agent" : "Agent");
  const suggestion = view?.skills.find((skill) => skill.examples.length)?.examples[0];
  const empty = tasks.length === 0 && !pending;
  const startForm = startFormFromCard(extensions, view?.extensionParams);
  const title = conversation?.title ?? `New chat with ${name}`;
  const newChat = () => router.push(`/chat?agent=${agentId}`);

  const messageColumn = "mx-auto w-full max-w-[760px]";
  // A name label goes above the first message of each run from one sender, so people and the agent are easy to tell apart.
  const spoke: { last: string | null } = { last: null };
  const sender = (speaker: Speaker, key: string) => {
    const who = [speaker.agentId, speaker.name, speaker.approvalId].join("\n");
    if (spoke.last === who) return [];
    spoke.last = who;
    return [<SenderLabel key={`who-${key}`} speaker={speaker} />];
  };
  const theAgent: Speaker = { name, agentId };
  const inWords = ({ message, task }: { message: ThreadMessage; task?: TrackedTask }) => answeredForm([...(task?.messages ?? []), message], task?.messages.length ?? 0, startForm);
  /** The conversation already shows this message, as part of its task or as one that never reached it. */
  const isShown = ({ id }: ThreadMessage) => tasks.some((task) => task.messages.some((message) => message.id === id) || facts[task.localId ?? ""]?.steering.some((entry) => entry.text && entry.messageId === id));
  const taskCard = (task: TrackedTask) => (
    <TaskCard key={`card-${task.taskId}`} task={task} approvals={approvals?.decisions.filter((decision) => decision.taskId === task.localId) ?? []}
      onDecided={refreshApprovals} onCancel={mayOperateOn(task) ? () => cancelTask(task) : undefined} />
  );

  const contextId = tasks.find((task) => task.contextId)?.contextId;
  const conversationMeta = (
    <div className="flex min-w-0 items-center gap-x-3 text-[11px] text-muted-foreground">
      <span className="min-w-0 truncate">{name}{advertisedName(agent) && <span className="hidden md:inline" title="Name on the agent's card"> ({advertisedName(agent)})</span>}{headerState && ` · ${headerState}`}</span>
      {/* On a phone the ID is on each task's card. */}
      {contextId && <Identifier kind="context" value={contextId} head={13} className="hidden md:inline-flex" />}
    </div>
  );

  return (
    <div className="flex flex-1 md:min-h-0">
      <ScreenTitle title={title} inView />
      <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
        <header className="top-chrome sticky z-30 flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b bg-background/90 px-4 py-2.5 backdrop-blur-xl md:static md:px-6 md:py-3">
          <AgentAvatar name={name} id={agentId} size="sm" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><h1 className="truncate text-sm font-medium">{title}</h1>{tasks.some((task) => task.origin === "discovered") && <Pill tone="neutral">Discovered</Pill>}</div>
            {conversationMeta}
          </div>
          <Button variant="outline" size="sm" onClick={() => showRail("options")} aria-label="Options" aria-pressed={railVisible && railTab === "options"}>
            <SlidersHorizontal /> <span className="hidden sm:inline">Options</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => showRail("sequence")}
            aria-label="Wire"
            aria-pressed={railVisible && railTab === "sequence"}
            className={cn("font-mono", railVisible && railTab === "sequence" && "border-brand/50 bg-brand-soft text-brand-text")}
          >
            {"{ }"} <span className="hidden sm:inline">Wire</span>
          </Button>
          {mayOperate && (
            <Button variant="ghost" size="icon-sm" onClick={newChat} aria-label="New conversation" title="New conversation">
              <SquarePen />
            </Button>
          )}
        </header>

        <div ref={scroller} className="flex flex-1 flex-col md:min-h-0 md:overflow-auto">
          {/* Sized to its content (flex-basis auto, no shrink). With a zero basis the column is capped at the pane height, the
              messages overflow it, and the bottom padding that should separate the last message from the composer is lost. */}
          <div ref={column} className={cn(messageColumn, "flex min-h-[40dvh] flex-[1_0_auto] flex-col gap-4 p-4 pb-6 md:min-h-full md:p-6")}>
            {empty && (
              <div className="m-auto flex max-w-[440px] flex-col items-center gap-3.5 text-center">
                <h2 className="font-heading text-2xl font-semibold tracking-tight text-balance">{locked ? name : `What should ${name} do?`}</h2>
                <p className="text-muted-foreground text-sm leading-relaxed">
                  {view?.description && <span className="line-clamp-3">{view.description}</span>}
                  {!locked && <span className="mt-1 block">Describe the work in a message. Use + to add files or data.</span>}
                </p>
                {suggestion && composer.mode === "open" && (
                  <button
                    type="button"
                    onClick={() => setSeed({ id: (seed?.id ?? 0) + 1, text: suggestion })}
                    className="border-brand text-brand-text hover:bg-brand-soft focus-visible:ring-ring/50 rounded-lg border px-3.5 py-2.5 text-left text-[13px] transition-colors outline-none focus-visible:ring-3"
                  >
                    {suggestion}
                  </button>
                )}
              </div>
            )}

            {tasks.map((fullTask) => {
              // Messages that only the agent's own history carried are shown apart, under their own label.
              const { received, history } = splitAgentHistory(fullTask.messages);
              const task = history.length ? { ...fullTask, messages: received } : fullTask;
              const firstAgent = task.messages.findIndex((message) => message.role === "agent");
              const cardAt = task.kind === "message" ? -1 : firstAgent >= 0 ? firstAgent : 0;
              // In-between status updates fold into one progress log; the last message, questions and results stay prominent.
              const lastIndex = task.messages.length - 1;
              const settled = settleArtifacts(task.artifacts, task.kind !== "message" && !isActiveState(task.state));
              const activity = settled.filter(isActivityArtifact);
              const results = settled.filter((artifact) => !isActivityArtifact(artifact));
              const { activityMessages, isUpdate, repeated } = planMessages(task, results);
              const activityMessageIds = new Set(activityMessages.map((message) => message.id));
              // Each run of consecutive updates becomes its own log, so the conversation keeps its order.
              const runs = new Map<number, ThreadMessage[]>();
              task.messages.forEach((message, index) => {
                if (!isUpdate(index)) return;
                const startsRun = index === 0 || !isUpdate(index - 1);
                if (startsRun) runs.set(index, [message]);
                else for (const [start, list] of runs) if (start + list.length === index) list.push(message);
              });
              const operable = mayOperateOn(task);
              const { steering = [] } = facts[task.localId ?? ""] ?? {};
              // The new task of a restart joins this conversation, which takes access to the whole agent.
              const restartable = operable && mayStartHere && !skillChoices && canRestart(task);
              const rows = task.messages.flatMap((message, index) => [
                ...(activityMessageIds.has(message.id) || isUpdate(index) || (repeated && index === lastIndex) ? [] : [
                  ...sender(message.role === "user" ? personOf(message, viewerId) : theAgent, message.id),
                  message.role === "user" ? (
                    <Fragment key={message.id}>
                      <UserBubble message={message} form={answeredForm(task.messages, index, startForm)} />
                      {steering.filter((entry) => entry.messageId === message.id).map((entry) => (
                        <Fragment key={entry.commandId}>
                          <SteeringChip entry={entry} />
                          {restartable && <RestartButton held={restartHeldBy(approvals?.block, task)} onClick={() => setRestart({ task, messageId: message.id, parts: outgoingFromParts(message.parts), progress: initialRestart(), attempt: 0 })} />}
                        </Fragment>
                      ))}
                    </Fragment>
                  ) : (
                    <AgentBubble key={message.id} message={message} taskState={task.kind === "message" ? undefined : task.state} onReply={(text) => void send([{ text, mediaType: "text/plain" }], task)}
                      extensions={extensions} a2ui={a2uiOn} answered={sending || index !== task.messages.length - 1} locked={composer.mode !== "open" || !operable}
                      onSubmitForm={(submission) => send([{ data: submission, mediaType: "application/json" }], task)} />
                  ),
                ]),
                ...(index === cardAt ? [taskCard(task)] : []),
                ...(runs.has(index) ? [...sender(theAgent, `log-${message.id}`), <ProgressLog key={`log-${message.id}`} messages={runs.get(index)!} active={isOpenTask(task)} agentName={name} />] : []),
              ]);
              // Messages that never reached the task (the agent refused them, or Taskbay cannot tell) are not in its history, so they are shown here.
              const unsent = steering.filter((entry) => entry.text && !task.messages.some((message) => message.id === entry.messageId));
              return (
                <div key={task.taskId} className="flex flex-col gap-3.5">
                  {operable && <LoadAgentHistoryButton task={task} onLoaded={upsertTask} />}
                  {task.origin === "discovered" && <DiscoveredMarker task={task} now={renderedAt} />}
                  {history.length > 0 && <AgentHistoryDivider>What Taskbay received</AgentHistoryDivider>}
                  {rows}
                  {unsent.map((entry) => (
                    <Fragment key={entry.commandId}>
                      {sender(personOf(entry, viewerId), entry.commandId)}
                      <UserBubble message={{ id: entry.messageId, role: "user", parts: normalizeParts([{ text: entry.text }]), timestamp: entry.sentAt }} />
                      <SteeringChip entry={entry} />
                      {restartable && <RestartButton held={restartHeldBy(approvals?.block, task)} onClick={() => setRestart({ task, messageId: entry.messageId, parts: [{ text: entry.text!, mediaType: "text/plain" }], progress: initialRestart(), attempt: 0 })} />}
                    </Fragment>
                  ))}
                  {a2uiOn && (
                    <A2uiSurfaces state={surfacesFromParts(task.messages.filter((message) => message.role === "agent").flatMap((message) => message.parts))}
                      interactive={!sending && composer.mode === "open" && operable && isOpenTask(task)} onAction={(message) => send([{ data: message, mediaType: "application/a2ui+json" }], task)} />
                  )}
                  {task.kind !== "message" && task.messages.length === 0 && taskCard(task)}
                  {(activity.length > 0 || activityMessages.length > 0) && [...sender(theAgent, `act-${task.taskId}`), <ActivityLog key="activity" artifacts={activity} messages={activityMessages} active={isOpenTask(task)} />]}
                  {results.flatMap((artifact) => [...sender(theAgent, artifact.artifactId), <ArtifactCard key={artifact.artifactId} artifact={artifact} />])}
                  {history.length > 0 && (
                    <>
                      <AgentHistoryDivider>History the agent returned</AgentHistoryDivider>
                      <p className="text-muted-foreground text-center text-xs">{AGENT_HISTORY_NOTE}</p>
                      {history.map((message) => message.role === "user" ? <UserBubble key={message.id} message={message} /> : <AgentBubble key={message.id} message={message} a2ui={a2uiOn} />)}
                    </>
                  )}
                </div>
              );
            })}
            {pending && !isShown(pending.message) && [...sender(YOU, pending.message.id), <UserBubble key={pending.message.id} message={pending.message} form={inWords(pending)} />]}
            {error && failedSend && !isShown(failedSend.message) &&
              [...sender(YOU, `failed-${failedSend.message.id}`), <UserBubble key={`failed-${failedSend.message.id}`} message={failedSend.message} form={inWords(failedSend)} notSent />]}
            {error && <CommandError failure={error}
              onStartNew={lastSend && !locked && mayStartHere ? () => { setError(null); void send(lastSend, undefined, { forceNew: true }); } : undefined}
              onRetry={failedSend && !locked && canResend(error) ? () => {
                const { parts, task } = failedSend;
                void send(parts, tasks.find((other) => other.taskId === task?.taskId) ?? task, { forceNew: !task });
              } : undefined} />}
          </div>
        </div>

        <div ref={composerBar} className="sticky bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-30 shrink-0 border-t bg-background md:static">
          <div className={messageColumn}>
            {composer.mode === "locked" && (
              <ComposerLocked lock={composer.lock} replaces={messageBox} text={!agent ? undefined : composer.lock.kind === "agent_unsupported" ? agentProblem(agent) : composer.lock.kind === "read_only" && !agent.canOperate ? accessNeeded(agent) : undefined}
                onPropose={setProposeFor} onCancelTask={setCancelTarget}
                onNewConversation={composer.lock.kind.startsWith("approval") ? newChat : undefined} />
            )}
            {/* Hidden instead of removed while it is locked, so nothing that was typed or attached is lost. */}
            <div ref={messageBox} hidden={locked}>
              <ReplyTargetPicker tasks={openTasks} value={target} newTask={mayStartHere} onChange={setOverride} />
              {skillChoices && !targetTask && (
                <label className="mx-4 mt-2.5 flex items-center gap-2 text-sm md:mx-6">
                  Skill
                  <NativeSelect value={skillChoice ?? ""} onChange={(event) => setSelectedSkill(event.target.value)}>
                    {skillChoices.map((skill) => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
                  </NativeSelect>
                </label>
              )}
              {startForm && target === NEW_TASK && (
                <details open={empty} className="mx-4 mt-2.5 rounded-xl border bg-card px-3 py-2 md:mx-6" data-testid="start-form">
                  <summary className="focus-visible:ring-ring/50 cursor-pointer rounded text-sm font-medium outline-none focus-visible:ring-3">Start with a form: {startForm.title}</summary>
                  <div className="pt-3 pb-1">
                    <StructuredForm form={startForm} disabled={sending || composer.mode !== "open"} onSubmit={(submission) => send([{ data: submission, mediaType: "application/json" }])} />
                  </div>
                </details>
              )}
              {agent && agentStatus(agent) === "unreachable" && (
                <p className="px-4 pt-2.5 text-xs text-warning md:px-6">This agent did not answer when Taskbay last asked. {agentProblem(agent)} A message may not get through.</p>
              )}
              {composer.mode === "open" && composer.notice && (
                <p role="status" className="text-info px-4 pt-2.5 text-xs md:px-6" data-testid="composer-notice">
                  {composer.notice.text} <Link href={`/approvals/${composer.notice.approvalId}` as Route} className="underline underline-offset-2">Open approval</Link>
                </p>
              )}
              <Composer
                inputModes={view?.inputModes ?? []}
                sending={sending}
                disabled={composer.mode !== "open" || restart?.progress.cancel.status === "running" || restart?.progress.start.status === "running"}
                seed={seed}
                hint={composer.mode === "locked" ? undefined : composer.hint}
                onSend={send}
              />
            </div>
          </div>
        </div>
      </div>

      {proposeFor && <RequestApprovalDialog taskId={proposeFor} open onOpenChange={(open) => { if (!open) setProposeFor(null); }} onCreated={refreshApprovals} />}
      {cancelTarget && <CancelTasksDialog taskId={cancelTarget} onClose={() => { setCancelTarget(null); refreshApprovals(); }} onUpdated={upsertTask} onWire={pushWire} />}
      {restart && (
        <RestartDialog
          open
          onOpenChange={(open) => { if (!open) setRestart(null); }}
          held={restartHeld(approvals?.block, restart.task) ? `${restartHeldBy(approvals?.block, restart.task)} The new task would be refused, so nothing is canceled now.` : undefined}
          progress={restart.progress}
          taskTitle={taskTitle(restart.task, 60)}
          onConfirm={() => void runRestartFrom("cancel")}
          onRetryStart={() => void runRestartFrom("start")}
          onSendAsInput={locked ? undefined : () => { const { parts, task } = restart; setRestart(null); void send(parts, task); }}
        />
      )}

      <SideRail
        open={railVisible}
        onOpenChange={wide ? setRailOpen : setSheetOpen}
        tab={railTab}
        onTab={setRailTab}
        entries={wire}
        agentName={name}
        options={{
          returnImmediately,
          onReturnImmediately: setReturnImmediatelyOverride,
          historyLength,
          onHistoryLength: setHistoryLength,
          outputModes,
          declaredOutputModes: view?.outputModes ?? [],
          onOutputModes: setOutOverride,
          tasks: tasks.filter((task) => task.kind !== "message"),
          refIds,
          onRefIds: setRefIds,
          tenant: tenantOptions.length > 1
            ? { options: tenantOptions, value: (newConversation ? sendTenant : tasks[0]?.tenant) ?? "", locked: !newConversation, onChange: (tenant) => setTenantChoice({ agentId, tenant }) }
            : undefined,
        }}
      />
    </div>
  );
}
