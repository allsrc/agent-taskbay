import type { MikroORM } from "@mikro-orm/core";
import { answerParts, planRun, type RunPlan } from "../adapters/agui/run-input";
import { RunTranslator, type AgUiEvent } from "../adapters/agui/translator";
import type { PersonActor } from "../application/ports/actor";
import type { ArtifactStore } from "../application/ports/artifact-store";
import { HELD_KINDS } from "../application/ports/command-dispatch";
import { CommandError } from "../application/services/task-command";
import { eventDigest } from "../application/services/event-identity";
import { observationPaused } from "../domain/task-state";
import { stateName } from "../../shared/task-view";
import { advertisedExtensionUris } from "./agent-extensions";
import { acceptCommand, waitForCommand } from "./commands";
import { readTaskFeed } from "./subscriptions";
import { withTaskQueries } from "./task-persistence";

export const agUiEnabled = () => process.env.A2A_AGUI_ENABLED === "true";

const encoder = new TextEncoder();
/** AG-UI HTTP+SSE framing: each `data:` payload is exactly one event object. */
const frame = (event: AgUiEvent) => encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
const asking = (state: string) => ["INPUT_REQUIRED", "AUTH_REQUIRED"].includes(stateName(state));

/** A message ID of the run's own. An ID has at most 255 characters, and a run ID alone may have as many. */
const runMessageId = (runId: string) => `ag-ui-${runId.length > 200 ? eventDigest(runId) : runId}`;
/** Refusals that are about the message's ID alone. */
const ABOUT_THE_ID = ["message_id_used", "message_id_reserved", "idempotency_key_used"];

interface RunOptions { orm?: MikroORM; store?: ArtifactStore }

/** What the run asks of the agent, and for an answer the task it answers with the messages that were already there. */
async function runCommand(actor: PersonActor, agentId: string, plan: RunPlan, options: RunOptions): Promise<{ input: Record<string, unknown>; localId?: string; baseline: string[] }> {
  if (plan.kind === "send") return { input: { text: plan.text, messageId: plan.messageId, contextId: plan.threadId }, baseline: [] };
  const view = await withTaskQueries(actor, (queries, organizationId) => queries.detail(organizationId, plan.localTaskId), options.orm);
  if (!view || view.agentId !== agentId || view.contextId !== plan.threadId) throw new CommandError("Unknown interrupt.", 404);
  if (!asking(view.state)) throw new CommandError("That interrupt is no longer open.", 409);
  return { localId: view.localId, baseline: view.messages.map((message) => message.id), input: plan.status === "abandoned"
    ? { action: "cancelTask", taskId: view.taskId, tenant: view.tenant }
    : { parts: answerParts(plan.payload), taskId: view.taskId, contextId: view.contextId, tenant: view.tenant, messageId: runMessageId(plan.runId) } };
}

/**
 * One AG-UI run is one durable A2A command; its events are translated from committed task state. Everything that can be refused is
 * refused here, before there is a stream. Each poll reads as `actor`, so the stream ends when that person loses access.
 */
export async function startAgUiRun(actor: PersonActor, agentId: string, body: unknown, signal: AbortSignal, options: RunOptions = {}): Promise<ReadableStream<Uint8Array>> {
  const plan = planRun(body);
  const { input, baseline, ...target } = await runCommand(actor, agentId, plan, options);
  const accept = (body: Record<string, unknown>) => acceptCommand(actor, agentId, body, `ag-ui:${eventDigest([agentId, plan.threadId, plan.runId])}`, options);
  const command = await accept(input).catch((error: unknown) => {
    // A client that asks again starts a new run with the same last message, and some number their messages from one. Such a run sends the
    // message under an ID of its own. A repetition of that run finds its key in use by "another" message first, and then its command.
    if (plan.kind === "send" && error instanceof CommandError && ABOUT_THE_ID.includes(error.kind ?? "")) return accept({ ...input, messageId: runMessageId(plan.runId) });
    throw error;
  });
  const advertisedExtensions = await advertisedExtensionUris(actor, agentId, options.orm).catch(() => []);
  const translator = new RunTranslator({ threadId: plan.threadId, runId: plan.runId }, baseline, { advertisedExtensions });
  let disconnected = false;
  // A reader who leaves ends the polling at once, also while the command is still on its way.
  const left = new AbortController(), ended = AbortSignal.any([signal, left.signal]);
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (events: AgUiEvent[]) => { if (!disconnected) for (const event of events) controller.enqueue(frame(event)); };
      emit(translator.start());
      try {
        const done = await waitForCommand(actor, command.id, ended, options.orm);
        const localId = target.localId ?? (done.resultJson as { localId?: string } | null)?.localId;
        if (!localId) throw new Error("The command produced no task.");
        const deadline = Date.now() + 50_000;
        while (!disconnected && !signal.aborted && Date.now() < deadline) {
          const { view, subscription } = await readTaskFeed(actor, localId, Number.MAX_SAFE_INTEGER, options.orm);
          if (!view) throw new Error("The task is no longer available.");
          emit(translator.observe(view));
          // After a resume the task still shows the old question until the agent's reply lands; wait for something new.
          const moved = plan.kind !== "resume" || !asking(view.state) || translator.agentMessagesSeen > baseline.length;
          if (observationPaused(view.state) && moved) { emit(translator.finish(view)); break; }
          if (subscription?.status === "stopped" && subscription.lastError) { emit(translator.error(subscription.lastError, "subscription_stopped")); break; }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        if (!translator.done && !disconnected && !signal.aborted)
          emit(translator.error("The task is still running; it continues durably. Query it by id or start a new run.", "run_timeout"));
      } catch (error) {
        // A message that Taskbay kept back says why, so a client can tell it from a lost connection.
        const held = error instanceof CommandError && HELD_KINDS.find((kind) => kind === error.kind);
        emit(translator.error(error instanceof Error && "status" in error ? error.message : "The durable task stream is unavailable; query the task before retrying.", held || "stream_unavailable"));
      } finally {
        if (!disconnected) controller.close();
      }
    },
    cancel() { disconnected = true; left.abort(); },
  });
}
