import type { Route } from "next";
import Link from "next/link";
import { Callout } from "@/components/patterns/data-display";
import { Button, buttonVariants } from "@/components/ui/button";
import { blockingApproval, type CommandFailure } from "@/lib/command-failure";
import { NOTHING_TO_READ } from "@/shared/approval-block";
import { startOver } from "@/shared/bar-text";

type Tone = "info" | "warning" | "danger";
interface Copy { tone: Tone; text: string }
const ANSWER_LOST = "Not sent. The agent's answer to your message before this one was lost, so it may have asked for an approval.";
const UNANSWERED = "Not sent. The agent asked for an approval, and Taskbay did not know that it got one. You had a part in this work,";

/**
 * What a failed send or cancel means and what to do next. Only `kind` picks the words: agent-supplied text is never used for copy,
 * and the message below is shown only for failures Taskbay has no words for (its own validation, a network error).
 */
export const COMMAND_ERROR_COPY: Record<string, Copy> = {
  task_not_found: { tone: "warning", text: "The agent no longer knows this task. Start a new one." },
  task_not_cancelable: { tone: "info", text: "This task can no longer be canceled. Its current state is shown above." },
  push_not_supported: { tone: "warning", text: "This agent does not support push notifications." },
  unsupported_operation: { tone: "warning", text: "This agent does not support that action." },
  content_type_not_supported: { tone: "warning", text: "The agent does not accept that kind of content. Try text, or another file type." },
  extended_card_not_configured: { tone: "info", text: "This agent has no extended Agent Card." },
  extension_required: { tone: "danger", text: "The agent needs an extension Taskbay does not support. See the agent page." },
  version_not_supported: { tone: "danger", text: "The agent does not support this protocol version. See the agent page." },
  invalid_request: { tone: "warning", text: "The agent rejected the request as malformed." },
  task_terminal: { tone: "info", text: "This task is finished. Start a new task in the same conversation." },
  whole_agent_required: { tone: "warning", text: "You need access to the whole agent to browse or track its tasks." },
  discovery_disabled: { tone: "info", text: "Task discovery is turned off for this agent." },
  listing_unsupported: { tone: "info", text: "This agent does not support listing tasks. You can still track a task if you know its ID." },
  task_changed: { tone: "info", text: "The task changed while its history was loading. Try again." },
  agent_unavailable: { tone: "warning", text: "The agent could not be reached." },
  agent_response_invalid: { tone: "warning", text: "The agent returned something Taskbay could not read." },
  task_not_found_on_agent: { tone: "warning", text: "The agent does not have a task with that ID." },
  unknown_agent: { tone: "warning", text: "This agent is not available." },
  uncertain: { tone: "warning", text: "Taskbay can't tell whether the agent received this. It will not resend automatically. Check the task before trying again." },
  // In the past tense: the words stay on screen after the approval was decided.
  approval_open: { tone: "warning", text: "Not sent. An approval was open in this conversation." },
  approval_unanswered: { tone: "warning", text: `${UNANSWERED} so someone else had to answer.` },
  approval_unknown: { tone: "warning", text: `${ANSWER_LOST} ${NOTHING_TO_READ}` },
  sender_not_permitted: { tone: "danger", text: "Not sent. The sender no longer has access to this agent." },
  // The server's own words speak of IDs and keys, which nobody chooses in the console.
  message_id_used: { tone: "warning", text: "This message was already sent, or is on its way. Look for it in the conversation before you send it again." },
  idempotency_key_used: { tone: "warning", text: "Taskbay could not match this with what you sent before. Reload the page, look at the conversation, and send it again if it is missing." },
  dispatch_failed: { tone: "warning", text: "The request could not be sent to the agent. Check the connection and try again." },
};
/** The one kind that needs more to know what helps: the server says whether the task is read again. */
const READ_AGAIN: Copy = { tone: "warning", text: `${ANSWER_LOST} Try again in a minute, ask someone else to look, or start a new conversation.` };
/** The server also says when there is no such person. */
const NOBODY_LEFT: Copy = { tone: "warning", text: `${UNANSWERED} and nobody was left who may answer. ${startOver("Cancel the task")}` };
const GENERIC = "The request could not be completed.";
const MESSAGE_LIMIT = 300;

/** Failures where the agent certainly never got the message, so sending it again cannot make a duplicate. `uncertain` is never here. */
const NOT_DELIVERED = new Set(["dispatch_failed", "agent_unavailable", "approval_open", "approval_unanswered", "approval_unknown"]);

export function canResend(failure: Pick<CommandFailure, "kind">): boolean {
  return NOT_DELIVERED.has(failure.kind ?? "");
}

export function commandErrorCopy(failure: Pick<CommandFailure, "kind" | "details">): Copy | undefined {
  if (failure.kind === "approval_unknown" && failure.details?.readAgain === true) return READ_AGAIN;
  const requests = failure.kind === "approval_unanswered" ? failure.details?.requests : undefined;
  if (Array.isArray(requests) && requests.some((request: { nobodyLeft?: unknown } | null) => request?.nobodyLeft === true)) return NOBODY_LEFT;
  return failure.kind ? COMMAND_ERROR_COPY[failure.kind] : undefined;
}

export function CommandError({ failure, onStartNew, onRetry, className }: {
  failure: CommandFailure;
  /** Offered for a finished task: send the same message as a new task in the same conversation. */
  onStartNew?: () => void;
  /** Left out while trying again is certain to fail. */
  onRetry?: () => void;
  className?: string;
}) {
  const copy = commandErrorCopy(failure);
  const message = failure.message.length > MESSAGE_LIMIT ? `${failure.message.slice(0, MESSAGE_LIMIT)}…` : failure.message;
  const approval = blockingApproval(failure);
  const startNew = failure.kind === "task_terminal" && onStartNew;
  const retry = !startNew && onRetry && !["task_not_found", "task_not_cancelable", "task_terminal"].includes(failure.kind ?? "");
  return (
    <Callout
      tone={copy?.tone ?? "danger"}
      className={className}
      action={(approval || startNew || retry) && (
        <div className="flex flex-wrap justify-end gap-2">
          {approval && <Link href={`/approvals/${encodeURIComponent(approval)}` as Route} className={buttonVariants({ size: "sm", variant: "outline" })}>Open approval</Link>}
          {startNew && <Button size="sm" variant="outline" onClick={onStartNew}>Start new task</Button>}
          {retry && <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>}
        </div>
      )}
    >
      <p>{copy?.text ?? (message || GENERIC)}</p>
    </Callout>
  );
}
