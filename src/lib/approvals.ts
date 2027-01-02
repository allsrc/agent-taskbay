import { barText, startOver } from "@/shared/bar-text";
import type { DecisionDetail, DecisionExecutionView, DecisionOutcome, DecisionRequestView, DecisionRisk, DecisionStatus, DecisionView, ExecutionStatus, ReviewerOption, ReviewerStanding } from "@/shared/decision-types";
import { isolate } from "../shared/isolate";
import type { Tone } from "../shared/tone";
import { stateLabel } from "../shared/task-view";

export const STATUS_LABEL: Record<DecisionStatus, string> = {
  pending: "Pending", approved: "Approved", rejected: "Rejected", changes_requested: "Changes requested",
  expired: "Expired", superseded: "Superseded",
};
export const STATUS_TONE: Record<DecisionStatus, Tone> = {
  pending: "warning", approved: "success", rejected: "danger", changes_requested: "info", expired: "neutral", superseded: "neutral",
};
export const RISK_TONE: Record<DecisionRisk, Tone> = { low: "success", medium: "warning", high: "danger" };
export const OUTCOME_LABEL: Record<DecisionOutcome, string> = {
  approve: "Approved", reject: "Rejected", edit: "Edited and approved", request_changes: "Requested changes", delegate: "Delegated",
};

/** Requests that can still be acted on (before the clock is considered). */
export const isOpen = (status: DecisionStatus) => status === "pending" || status === "changes_requested";
export const isExpired = (expiresAt: string, now = Date.now()) => new Date(expiresAt).getTime() <= now;

/** The version a decision is about: the one the request names. */
export const currentRevision = ({ request, revisions }: Pick<DecisionDetail, "request" | "revisions">) =>
  revisions.find((revision) => revision.number === request.currentRevision) ?? revisions.at(-1);

/**
 * Why the signed-in person may not decide an open request, or null when they may. It words what the server answered in `viewer`.
 * `assignee` is the name of the person it is assigned to, for a screen that knows it and knows that it is someone else.
 */
export function whyNotYou({ status, viewer }: { status: DecisionStatus; viewer?: ReviewerStanding }, assignee?: string): string | null {
  if (viewer?.mayDecide) return null;
  // Only whoever opened it can close a request that was sent back.
  if (status === "changes_requested") return viewer?.nobodyLeft ? `A reviewer asked for changes, and nobody is left who may approve a new version. ${startOver(viewer.mayReject ? "Withdraw it" : "Cancel the task")}`
    : "A reviewer asked for changes. It can be decided once there is a new version.";
  if (viewer?.barred) return barText({ ...viewer, barred: viewer.barred });
  if (viewer?.nobodyLeft) return `Nobody is left who may approve it. ${viewer.mayReject ? startOver("Reject it") : "An administrator can give somebody else access to the agent."}`;
  if (assignee) return `This approval is assigned to ${isolate(assignee)}.`;
  return viewer?.mayReject ? "Someone else must decide it." : "Someone else must decide it. You can read it.";
}

/** A person in a list of reviewers. Someone who had a part in the work is listed, so nobody wonders where they are, but cannot be chosen. */
export const reviewerLabel = ({ displayName, role, self, barred }: ReviewerOption) => `${isolate(displayName)}${self ? " (you)" : ""} · ${barred ? "had a part in this work" : role}`;

/** What a decision was. Whoever rejects a request they opened withdraws it. */
export const outcomeLabel = (decision: Pick<DecisionView, "outcome" | "reviewerUserId">, request: Pick<DecisionRequestView, "requesterUserId">) =>
  decision.outcome === "reject" && decision.reviewerUserId === request.requesterUserId ? "Withdrawn" : OUTCOME_LABEL[decision.outcome];

/** Said about a decision by someone who had a part in the work. Rejecting is open to everyone, so that needs no permission from this installation. */
export const selfReviewNote = (decision: Pick<DecisionView, "outcome" | "selfReview">) => !decision.selfReview ? null
  : decision.outcome === "reject" ? "By someone who had a part in the work." : "Decided by someone who had a part in the work; this installation allows it.";

function span(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d`;
}
export function expiryLabel(expiresAt: string, now = Date.now()) {
  const delta = new Date(expiresAt).getTime() - now;
  return delta > 0 ? `Expires in ${span(delta)}` : `Expired ${span(-delta)} ago`;
}

export const shortDigest = (digest: string) => digest.slice(0, 12);

/** Plain-language outcome of an approved action: what was sent and what the agent then did. */
export function executionSummary(execution: Pick<DecisionExecutionView, "status" | "observedTaskState" | "error">) {
  const labels: Record<ExecutionStatus, string> = {
    pending: "Queued to send to the agent", dispatching: "Sending to the agent", succeeded: "Delivered to the agent",
    failed: "Not delivered to the agent", uncertain: "Delivery outcome unknown — not resent automatically",
  };
  const base = labels[execution.status];
  return execution.observedTaskState ? `${base}; task is now ${stateLabel(execution.observedTaskState).toLowerCase()}` : base;
}

/**
 * Reuses one idempotency key per identical request so a retry or double click replays the same decision,
 * while a changed request (different outcome, text or rationale) gets a fresh key.
 */
export class IdempotencyKeys {
  private readonly keys = new Map<string, string>();
  constructor(private readonly generate: () => string = () => crypto.randomUUID()) {}
  keyFor(scope: string): string {
    let key = this.keys.get(scope);
    if (!key) { key = this.generate(); this.keys.set(scope, key); }
    return key;
  }
  clear() { this.keys.clear(); }
}
