import { randomUUID } from "node:crypto";
import { chatRefusal } from "../../domain/card-view";
import { SIGN_IN_TEXT, signInTooOld } from "../../domain/channel-model";
import { CLICK_KEY, executionStatus, type ClickEvidence, type DecisionExecutionRecord, type DecisionOutcome, type DecisionPolicy, type DecisionRecord, type DecisionRefusal,
  type DecisionRequestRecord, type DecisionRequestStatus, type DecisionRevisionRecord, type DecisionRisk, type ProposedAction } from "../../domain/decision-model";
import { IS_CHAT, systemActor, type PersonActor } from "../ports/actor";
import { AuthenticationError, AuthorizationError } from "../ports/identity";
import type { AuditAuthor } from "../ports/audit-log";
import type { DecisionPorts, DecisionUnitOfWork } from "../ports/decisions";
import type { Clock } from "../ports/clock";
import type { AuditAction } from "../../../shared/audit-actions";
import { DELIVERY_ID_PREFIX } from "../../../shared/approval-block";
import { NO_EDIT_TEXT, OTHER_FORM_TEXT, barText, stuckText } from "../../../shared/bar-text";
import { barFor, loadEditBlocks, loadInvolvement, loadStuck } from "./approval-gate";
import { asksForForm, asksForOtherForm, asksSomethingElse } from "./approved-question";
import { shownQuestion } from "./shown-question";
import { authorize, isAdministrator } from "./authorization";
import { eventDigest } from "./event-identity";
import { CommandError } from "./task-command";
import type { JsonValue } from "../../domain/persistence-model";
import { barReason, involvement } from "../../domain/review-rule";
import { finishedTask } from "../../domain/task-state";
import type { NotificationEvent } from "../../domain/notification-model";
import { parseFormDefinition, validateForm } from "../../../shared/structured-form";

export class DecisionError extends Error {
  /** `code` is there for every refusal of `decide`. */
  constructor(message: string, public readonly status: number, public readonly code?: DecisionRefusal) { super(message); }
}
/** These, and every status of 500 or more, say nothing about the request itself. */
const MAY_PASS: readonly number[] = [408, 429];
/** Why `decide` said no, whatever kind of error it used. Undefined for a fault that may pass, such as a lost database. */
export function refusalOf(error: unknown): DecisionRefusal | undefined {
  if (error instanceof DecisionError) return error.code ?? "invalid";
  // The approved text cannot be sent: the agent was removed, for example, or it requires an extension that Taskbay does not support.
  if (error instanceof CommandError) return error.status >= 400 && error.status < 500 && !MAY_PASS.includes(error.status) ? "invalid" : undefined;
  return error instanceof AuthorizationError || error instanceof AuthenticationError ? "not_allowed" : undefined;
}

export const MAX_DECISION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const ALL_OUTCOMES: DecisionOutcome[] = ["approve", "reject", "edit", "request_changes", "delegate"];
export const DEFAULT_POLICY: DecisionPolicy = { allowedOutcomes: ALL_OUTCOMES, separationOfDuties: true };
/** What reviewers may choose. A rejection is always among it, also on requests stored without: an open request holds its conversation, so anyone must be able to end it. */
export const withRejection = (allowed: readonly DecisionOutcome[]): DecisionOutcome[] => [...new Set<DecisionOutcome>([...allowed, "reject"])];
/** Saying no is never hard, and it authorizes nothing. The other outcomes leave somebody else with work, who has to know why. */
const NEEDS_REASON: ReadonlySet<DecisionOutcome> = new Set(["edit", "request_changes", "delegate"]);
const BARRED_REVIEWER = "This person had a part in the work, so someone else must review it.";
const MAX_ACTION_DATA_BYTES = 64 * 1024;
/** Closing a request that ran out or whose task is finished is Taskbay's own act, whoever happened to notice. */
const SWEEP = systemActor("decision-sweep");
/** Deliveries stop being refreshed this long after approval, even if the task never finishes. */
const EXECUTION_WATCH_MS = 7 * 24 * 60 * 60 * 1000;
export const EXPIRY_WARNING_MS = 15 * 60 * 1000;

export function actionDigest(action: ProposedAction) {
  if (action.kind === "send_data") return eventDigest({ kind: action.kind, form: action.form, values: action.values });
  return eventDigest({ kind: action.kind, text: action.text, data: (action.data ?? null) as JsonValue });
}

const MAX_FORM_BYTES = 64 * 1024;
/** Whether one form fits both actions. The order of its keys does not matter: a database keeps none. */
const sameForm = (a: ProposedAction, b: ProposedAction) => a.kind !== "send_data" || b.kind !== "send_data" || eventDigest(a.form) === eventDigest(b.form);

export function validateAction(action: ProposedAction): ProposedAction {
  if (action?.kind === "send_data") {
    const form = action.form as unknown;
    if (typeof form !== "object" || form === null || Array.isArray(form) || JSON.stringify(form).length > MAX_FORM_BYTES)
      throw new DecisionError("A structured action needs a form definition of at most 64 KB.", 400);
    const definition = parseFormDefinition(form);
    if (!definition) throw new DecisionError("The form definition is not in the supported subset.", 400);
    const values = action.values as unknown;
    if (typeof values !== "object" || values === null || Array.isArray(values)) throw new DecisionError("A structured action needs a values object.", 400);
    const declared = new Set(definition.fields.map((field) => field.key));
    const extra = Object.keys(values).find((key) => !declared.has(key));
    if (extra) throw new DecisionError(`The value "${extra}" is not a field of the form.`, 400);
    const { submission, errors } = validateForm(definition, values as Record<string, string | number | boolean | undefined>);
    const first = Object.entries(errors)[0];
    if (first) throw new DecisionError(`Invalid value for "${first[0]}": ${first[1]}.`, 400);
    // The validated, coerced submission is what is stored, digested and sent: declared keys only, declared types only.
    return { kind: "send_data", form: action.form, values: submission };
  }
  if (action?.kind !== "send_message" || typeof action.text !== "string" || !action.text.trim() || action.text.length > 20_000)
    throw new DecisionError("A proposed action needs a send_message or send_data kind with valid content.", 400);
  if (action.data !== undefined && (typeof action.data !== "object" || action.data === null || Array.isArray(action.data) ||
    JSON.stringify(action.data).length > MAX_ACTION_DATA_BYTES)) throw new DecisionError("Proposed action data is invalid or too large.", 400);
  return { kind: "send_message", text: action.text, ...(action.data ? { data: action.data } : {}) };
}

const ACTIVE = ["pending", "changes_requested"];
/** The start of every request key that Taskbay makes for a request an agent opened. Callers cannot use it. */
export const AGENT_KEY = "agent:";

export interface OpenDecisionInput {
  principal: PersonActor;
  taskId: string;
  requestKey: string;
  title: string;
  summary: string;
  risk: DecisionRisk;
  action: ProposedAction;
  expiresAt: Date;
  policy?: Partial<DecisionPolicy>;
  assignedMembershipId?: string | null;
}

export interface DecideInput {
  principal: PersonActor;
  requestId: string;
  outcome: DecisionOutcome;
  rationale: string;
  /** The revision number the reviewer actually saw; a newer revision invalidates the decision. */
  expectedRevision: number;
  idempotencyKey: string;
  edit?: ProposedAction;
  /** With an edit: the mark of the question that the reviewer saw. The changed text answers that one and no other. */
  question?: string;
  delegateMembershipId?: string;
  /** The press behind a decision made in a chat. Its key is `click:<clickId>`, and nobody else can use such a key. */
  evidence?: ClickEvidence;
}

export type DecideResult =
  | { kind: "decided"; request: DecisionRequestRecord; decision: DecisionRecord; execution: DecisionExecutionRecord | null; replay: boolean }
  /** The refusal itself is durable (the request is now expired/superseded); callers report an error after commit. */
  | { kind: "refused"; reason: "expired" | "superseded"; request: DecisionRequestRecord };

export class DecisionService {
  /** `selfReview`: people may decide work they had a part in. Left out, they may not. */
  constructor(private readonly work: DecisionUnitOfWork, private readonly clock: Clock = { now: () => new Date() }, private readonly selfReview = false) {}

  /** Every state change is audited and announces itself to live views in the same transaction. */
  private async record(ports: DecisionPorts, author: AuditAuthor, request: Pick<DecisionRequestRecord, "organizationId" | "taskId" | "agentId">, fact: { action: AuditAction; targetId: string; eventKey: string; data?: Record<string, JsonValue> }, event: NotificationEvent) {
    await ports.audit.append(request.organizationId, author, { ...fact, agentId: request.agentId, taskId: request.taskId });
    await ports.freshen(request.organizationId, request.taskId);
    await ports.notify(request.organizationId, event);
  }

  private async close(ports: DecisionPorts, request: DecisionRequestRecord, status: "expired" | "superseded", now: Date, author: AuditAuthor = SWEEP) {
    const closed = await ports.decisions.updateRequest({ ...request, status, updatedAt: now });
    await this.record(ports, author, request, { action: `decision.${status}`, targetId: request.id, eventKey: `decision-${status}:${request.id}` },
      { kind: `approval.${status}`, taskId: request.taskId, subjectId: request.id, ...(author.kind === "person" ? { actorUserId: author.userId } : {}) });
    return closed;
  }

  /** A new version counts as written for the question of now, so its form has to be the one that is asked for. The agent brings the form of its own request with it. */
  private async requireAskedForm(ports: DecisionPorts, request: DecisionRequestRecord, action: ProposedAction) {
    if (request.requesterUserId !== null && await asksForOtherForm(ports.questions, request.organizationId, request.taskId, action)) throw new DecisionError(OTHER_FORM_TEXT, 409, "outdated");
  }

  async open(input: OpenDecisionInput) {
    authorize(input.principal, "operate");
    if (!input.requestKey || input.requestKey.length > 255) throw new DecisionError("A request key of 1–255 characters is required.", 400);
    if (input.requestKey.startsWith(AGENT_KEY)) throw new DecisionError(`Request keys that start with "${AGENT_KEY}" belong to requests that agents open.`, 400);
    if (!input.title.trim() || input.title.length > 300 || input.summary.length > 4000) throw new DecisionError("Invalid decision title or summary.", 400);
    if (!["low", "medium", "high"].includes(input.risk)) throw new DecisionError("Invalid risk.", 400);
    const action = validateAction(input.action);
    const now = this.clock.now();
    if (input.expiresAt <= now || input.expiresAt.getTime() - now.getTime() > MAX_DECISION_LIFETIME_MS)
      throw new DecisionError("Expiry must be in the future and within 30 days.", 400);
    const allowed = (input.policy?.allowedOutcomes ?? ALL_OUTCOMES).filter((outcome) => ALL_OUTCOMES.includes(outcome));
    if (!allowed.includes("approve") && !allowed.includes("edit")) throw new DecisionError("A policy must allow an approving outcome.", 400);
    if (input.policy?.separationOfDuties === false && !this.selfReview) throw new DecisionError("On this installation nobody may decide their own request.", 403);
    const policy: DecisionPolicy = { allowedOutcomes: withRejection(allowed), separationOfDuties: input.policy?.separationOfDuties ?? !this.selfReview };
    return this.work.run(input.principal, async (ports) => {
      const task = await ports.tasks.findById(input.principal.organizationId, input.taskId);
      if (!task) throw new DecisionError("Task not found.", 404);
      if (task.kind !== "task" || !task.remoteTaskId) throw new DecisionError("Decisions apply only to A2A tasks.", 409);
      ports.requireOperate(task.agentId, task.skillId ?? null);
      if (finishedTask(task)) throw new DecisionError("The task is already finished.", 409);
      // The form gives the values their names, and a reviewer reads those. So nobody may bring names of their own, nor those of an earlier question.
      if (action.kind === "send_data" && !asksForForm(await ports.questions.tasks.latestPrompt(task), action.form))
        throw new DecisionError("The agent does not ask to fill in this form now. Use the one in its newest question, or propose a text.", 400);
      if (input.assignedMembershipId) {
        const [assignee] = await ports.operators(task.organizationId, { agentId: task.agentId, skillId: task.skillId ?? null }, [input.assignedMembershipId]);
        if (!assignee) throw new DecisionError("The assignee cannot operate this agent.", 422);
        const { userId } = input.principal;
        const part = involvement(assignee.userId, { requesterUserId: userId, authorUserId: userId }, (await ports.gate.contributors(task.organizationId, [task.id])).get(task.id) ?? []);
        if (barReason(part, { selfReview: this.selfReview, separationOfDuties: policy.separationOfDuties })) throw new DecisionError(BARRED_REVIEWER, 422);
      }
      return this.persist(ports, task, { author: input.principal, requestKey: input.requestKey, title: input.title.trim(), summary: input.summary, risk: input.risk,
        action, policy, assignedMembershipId: input.assignedMembershipId ?? null, expiresAt: input.expiresAt, now });
    });
  }

  /**
   * Opens a request the agent asked for (ADR 0023). There is no signed-in user: the request has no requester, the revision is
   * authored by "agent", and the audit fact has no actor. The agent can only create a pending request; deciding stays with
   * authenticated reviewers. Called inside the observation transaction, so every refusal happens before any write.
   */
  async openFromAgent(ports: DecisionPorts, input: { organizationId: string; taskId: string; requestKey: string; title: string; summary: string; risk: DecisionRisk;
    action: ProposedAction; lifetimeMs: number }) {
    if (!input.requestKey || input.requestKey.length > 255) throw new DecisionError("A request key of 1–255 characters is required.", 400);
    if (!input.title.trim() || input.title.length > 300 || input.summary.length > 4000) throw new DecisionError("Invalid decision title or summary.", 400);
    if (!["low", "medium", "high"].includes(input.risk)) throw new DecisionError("Invalid risk.", 400);
    const action = validateAction(input.action);
    const now = this.clock.now();
    const task = await ports.tasks.findById(input.organizationId, input.taskId);
    if (!task || task.kind !== "task" || !task.remoteTaskId) throw new DecisionError("Decisions apply only to A2A tasks.", 409);
    if (finishedTask(task)) throw new DecisionError("The task is already finished.", 409);
    return this.persist(ports, task, { author: { kind: "agent" }, requestKey: input.requestKey, title: input.title.trim(), summary: input.summary, risk: input.risk, action,
      policy: DEFAULT_POLICY, assignedMembershipId: null, expiresAt: new Date(now.getTime() + input.lifetimeMs), now });
  }

  /** Writes the request and its first revision, idempotent on the key, superseding older open requests on the task. */
  private async persist(ports: DecisionPorts, task: NonNullable<Awaited<ReturnType<DecisionPorts["tasks"]["findById"]>>>, input: {
    author: PersonActor | { kind: "agent" }; requestKey: string; title: string; summary: string; risk: DecisionRisk; action: ProposedAction; policy: DecisionPolicy;
    assignedMembershipId: string | null; expiresAt: Date; now: Date }) {
    const { now, action, author } = input;
    const authorUserId = author.kind === "person" ? author.userId : null;
    const id = randomUUID();
    const request: DecisionRequestRecord = {
      id, organizationId: task.organizationId, taskId: task.id, agentId: task.agentId, tenant: task.tenant, skillId: task.skillId ?? null,
      kind: action.kind, status: "pending", requestKey: input.requestKey, title: input.title, summary: input.summary, risk: input.risk,
      policy: input.policy, requesterUserId: authorUserId, assignedMembershipId: input.assignedMembershipId, currentRevision: 1,
      expiresAt: input.expiresAt, createdAt: now, updatedAt: now, version: 1,
    };
    const revision: DecisionRevisionRecord = { id: randomUUID(), organizationId: task.organizationId, requestId: id, number: 1, action,
      digest: actionDigest(action), authorType: author.kind === "person" ? "user" : "agent", authorUserId, createdAt: now };
    const result = await ports.decisions.insertRequest(request, revision);
    if (!result.created) {
      // A repeated open must describe the same intent; otherwise the key is being reused.
      const [first] = await ports.decisions.revisions(task.organizationId, result.request.id);
      if (result.request.taskId !== task.id || first?.digest !== revision.digest) throw new DecisionError("This request key already belongs to a different request.", 409);
      return { request: result.request, created: false };
    }
    // Only one approval may be live per task: older open requests can no longer authorize anything.
    for (const older of await ports.decisions.lockActiveForTask(task.organizationId, task.id)) {
      if (older.id === id) continue;
      if (author.kind === "person" && older.requesterUserId === null) {
        // A person's request must not end the agent's own question without an answer to it. The refusal undoes the insert above.
        if (older.expiresAt > now) throw new DecisionError(older.status === "changes_requested"
          ? "The agent's own request was sent back for changes. Submit a revised proposal on that request instead."
          : "The agent is waiting for a decision on its own request. Decide that one first.", 409);
        await this.close(ports, older, "expired", now);
        continue;
      }
      await this.close(ports, older, "superseded", now, author);
    }
    await this.record(ports, author, request, { action: "decision.requested", targetId: id, eventKey: `decision-requested:${id}` },
      { kind: "approval.requested", taskId: task.id, subjectId: id, ...(authorUserId ? { actorUserId: authorUserId } : {}) });
    return { request: result.request, created: true };
  }

  /** The proposer (or an operator) submits a new revision; any earlier review no longer applies. */
  async revise(input: { principal: PersonActor; requestId: string; action: ProposedAction; expectedRevision: number }) {
    authorize(input.principal, "operate");
    const action = validateAction(input.action);
    return this.work.run(input.principal, async (ports) => {
      const request = await ports.decisions.lockRequest(input.principal.organizationId, input.requestId);
      if (!request) throw new DecisionError("Decision request not found.", 404);
      // Without a read grant the request does not exist for this reviewer; with one, operate is still required.
      if (!ports.canRead(request.agentId, request.skillId)) throw new DecisionError("Decision request not found.", 404);
      ports.requireOperate(request.agentId, request.skillId);
      const now = this.clock.now();
      if (!ACTIVE.includes(request.status)) throw new DecisionError("This request is closed.", 409);
      if (now >= request.expiresAt) throw new DecisionError("This request has expired.", 409);
      if (input.expectedRevision !== request.currentRevision) throw new DecisionError("The request changed; reload it.", 409);
      if (action.kind !== request.kind) throw new DecisionError("A revision cannot change the kind of action.", 422);
      const before = (await ports.decisions.revisions(request.organizationId, request.id)).find((candidate) => candidate.number === request.currentRevision);
      if (before && !sameForm(action, before.action)) throw new DecisionError("A revision can change the values but not the form they answer.", 422);
      await this.requireAskedForm(ports, request, action);
      const revision: DecisionRevisionRecord = { id: randomUUID(), organizationId: request.organizationId, requestId: request.id,
        number: request.currentRevision + 1, action, digest: actionDigest(action), authorType: "user",
        authorUserId: input.principal.userId, createdAt: now };
      await ports.decisions.appendRevision(revision);
      const updated = await ports.decisions.updateRequest({ ...request, status: "pending", currentRevision: revision.number, updatedAt: now });
      await this.record(ports, input.principal, request, { action: "decision.revised", targetId: revision.id, eventKey: `decision-revised:${revision.id}` },
        { kind: "approval.revised", taskId: request.taskId, subjectId: request.id, actorUserId: input.principal.userId });
      return { request: updated, revision };
    });
  }

  async decide(input: DecideInput): Promise<DecideResult> {
    authorize(input.principal, "operate");
    if (!ALL_OUTCOMES.includes(input.outcome)) throw new DecisionError("Unknown decision outcome.", 400, "invalid");
    if (!input.idempotencyKey || input.idempotencyKey.length > 255) throw new DecisionError("An idempotency key of 1–255 characters is required.", 400, "invalid");
    const { evidence } = input, chat = IS_CHAT[input.principal.surface];
    if (evidence ? !chat || input.idempotencyKey !== CLICK_KEY + evidence.clickId : input.idempotencyKey.startsWith(CLICK_KEY))
      throw new DecisionError(`Idempotency keys that start with "${CLICK_KEY}" belong to buttons in a chat.`, 400, "invalid");
    if (typeof input.rationale !== "string" || input.rationale.length > 4000 ||
      (NEEDS_REASON.has(input.outcome) && !input.rationale.trim())) throw new DecisionError("A rationale is required for this decision.", 400, "invalid");
    if (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 1) throw new DecisionError("expectedRevision is required.", 400, "invalid");
    if (input.outcome === "edit" && !input.edit) throw new DecisionError("An edit needs the edited action.", 400, "invalid");
    if (input.outcome === "delegate" && !input.delegateMembershipId) throw new DecisionError("A delegation needs a delegate.", 400, "invalid");
    if (input.outcome !== "edit" && input.edit) throw new DecisionError("Only an edit carries edited content.", 400, "invalid");
    if (input.outcome !== "edit" && input.question) throw new DecisionError("Only an edit says which question it answers.", 400, "invalid");
    if (input.outcome !== "delegate" && input.delegateMembershipId) throw new DecisionError("Only a delegation names a delegate.", 400, "invalid");
    const edit = input.edit ? validateAction(input.edit) : undefined;
    const inputDigest = eventDigest({ requestId: input.requestId, outcome: input.outcome, rationale: input.rationale,
      expectedRevision: input.expectedRevision, edit: (edit ?? null) as JsonValue, delegate: input.delegateMembershipId ?? null, ...(input.question ? { question: input.question } : {}) });

    return this.work.run(input.principal, async (ports): Promise<DecideResult> => {
      const org = input.principal.organizationId;
      const request = await ports.decisions.lockRequest(org, input.requestId);
      if (!request) throw new DecisionError("Decision request not found.", 404, "not_found");
      // Without a read grant the request does not exist for this reviewer; with one, operate is still required.
      if (!ports.canRead(request.agentId, request.skillId)) throw new DecisionError("Decision request not found.", 404, "not_found");
      ports.requireOperate(request.agentId, request.skillId);

      // A replay of the same decision returns the original outcome and never dispatches again.
      const prior = await ports.decisions.findDecisionByKey(org, input.idempotencyKey);
      if (prior) {
        if (prior.requestId !== request.id || prior.inputDigest !== inputDigest || prior.reviewerUserId !== input.principal.userId)
          throw new DecisionError("This idempotency key already belongs to a different decision.", 409, "invalid");
        return { kind: "decided", request, decision: prior, execution: await ports.decisions.findExecutionByDecision(org, prior.id) ?? null, replay: true };
      }

      const now = this.clock.now();
      if (!ACTIVE.includes(request.status)) throw new DecisionError(`This request is already ${request.status.replace("_", " ")}.`, 409, "closed");
      if (now >= request.expiresAt) return { kind: "refused", reason: "expired", request: await this.close(ports, request, "expired", now) };
      // Not `tasks`: a task this reviewer cannot see is still there, and must not close the request for everyone.
      const task = await ports.facts.task(org, request.taskId);
      if (!task || finishedTask(task) || !task.remoteTaskId) return { kind: "refused", reason: "superseded", request: await this.close(ports, request, "superseded", now) };
      const rejects = input.outcome === "reject";
      // The person who opened a request may always take it back, whatever it is waiting for and whatever its policy allows.
      const withdraws = rejects && request.requesterUserId === input.principal.userId;
      if (request.status !== "pending" && !withdraws) throw new DecisionError("Awaiting a revised proposal before it can be decided.", 409, "awaiting_revision");
      if (!withRejection(request.policy.allowedOutcomes).includes(input.outcome)) throw new DecisionError("Policy does not allow this outcome.", 403, "outcome_not_allowed");
      const involved = await loadInvolvement({ gate: ports.gate, requests: ports.decisions }, org, [request]);
      const part = involved.part(request, input.principal.userId);
      // A rejection authorizes nothing, so neither a part in the work nor an assignment stands in its way. No request can lock a conversation.
      const barred = barFor(request, part, this.selfReview);
      const assignedToOther = request.assignedMembershipId && request.assignedMembershipId !== input.principal.membershipId && !isAdministrator(ports.actor);
      if ((barred || assignedToOther) && !rejects) {
        const stuck = (await loadStuck(ports, org, [request], involved, this.selfReview)).get(request.id);
        throw new DecisionError(barred ? barText({ barred, likely: involved.likely(request.taskId, input.principal.userId), ...stuck }) : stuck ? stuckText({ ...stuck, mayReject: true }) : "This request is assigned to someone else.",
          403, barred ? "barred" : "assigned_elsewhere");
      }
      if (edit && !this.selfReview && (await loadEditBlocks(ports.gate, org, [request.taskId], input.principal.userId, now)).has(request.taskId)) throw new DecisionError(NO_EDIT_TEXT, 403, "barred");
      if (input.expectedRevision !== request.currentRevision) throw new DecisionError("A newer revision exists; review it before deciding.", 409, "outdated");

      const revisions = await ports.decisions.revisions(org, request.id);
      let revision = revisions.find((candidate) => candidate.number === request.currentRevision);
      if (!revision) throw new DecisionError("Decision revision is missing.", 500, "invalid");
      if (chat) await this.checkChat(ports, input, request, revision, now);
      if (input.outcome === "delegate") {
        const [delegate] = input.delegateMembershipId === input.principal.membershipId ? [] : await ports.operators(org, request, [input.delegateMembershipId!]);
        if (!delegate) throw new DecisionError("The delegate cannot operate this agent.", 422, "invalid");
        if (barFor(request, involved.part(request, delegate.userId), this.selfReview)) throw new DecisionError(BARRED_REVIEWER, 422, "invalid");
      }
      if (edit && edit.kind !== revision.action.kind) throw new DecisionError("An edit cannot change the kind of action.", 422, "invalid");
      if (edit && !sameForm(edit, revision.action))
        throw new DecisionError("An edit can change the values but not the form they answer.", 422, "invalid");
      if (edit && actionDigest(edit) === revision.digest) throw new DecisionError("The edit does not change the proposal.", 422, "invalid");
      if (input.question && await asksSomethingElse(ports.questions, org, { taskId: request.taskId, askedAt: now, shown: input.question }))
        throw new DecisionError("The agent asks something else now than what you saw. Read its question, then decide again.", 409, "outdated");
      if (edit) await this.requireAskedForm(ports, request, edit);

      let nextStatus: DecisionRequestStatus = request.status;
      let nextRevision = request.currentRevision;
      let assigned = request.assignedMembershipId;
      if (input.outcome === "edit") {
        revision = { id: randomUUID(), organizationId: org, requestId: request.id, number: request.currentRevision + 1, action: edit!,
          digest: actionDigest(edit!), authorType: "user", authorUserId: input.principal.userId, createdAt: now };
        await ports.decisions.appendRevision(revision);
        nextRevision = revision.number;
      }
      if (input.outcome === "approve" || input.outcome === "edit") nextStatus = "approved";
      else if (input.outcome === "reject") nextStatus = "rejected";
      else if (input.outcome === "request_changes") nextStatus = "changes_requested";
      else assigned = input.delegateMembershipId!;

      const decision = await ports.decisions.insertDecision({
        id: randomUUID(), organizationId: org, requestId: request.id, revisionId: revision.id, revisionDigest: revision.digest,
        outcome: input.outcome, rationale: input.rationale, reviewerUserId: input.principal.userId,
        reviewerMembershipId: input.principal.membershipId, delegateMembershipId: input.delegateMembershipId ?? null,
        idempotencyKey: input.idempotencyKey, inputDigest, createdAt: now,
        // Stored whether or not it was allowed to matter, so the record shows it.
        policy: { ...request.policy, selfReview: part !== null, ...(input.question ? { question: input.question } : {}) },
      });
      const updated = await ports.decisions.updateRequest({ ...request, status: nextStatus, currentRevision: nextRevision, assignedMembershipId: assigned, updatedAt: now });

      let execution: DecisionExecutionRecord | null = null;
      if (nextStatus === "approved") {
        // The command carries exactly the approved revision's content, addressed by the request's own scope.
        const messageId = `${DELIVERY_ID_PREFIX}${decision.id}`;
        const command = await ports.acceptCommand({ organizationId: org, agentId: request.agentId, tenant: request.tenant, skillId: request.skillId,
          idempotencyKey: `decision:${decision.id}`, messageId, taskRemoteId: task.remoteTaskId, contextId: task.remoteContextId,
          approval: { requestId: request.id, decisionId: decision.id, revision: revision.number, revisionDigest: revision.digest },
          ...(revision.action.kind === "send_data"
            ? { text: "", parts: [{ data: revision.action.values, mediaType: "application/json" }] }
            : { text: revision.action.text, data: revision.action.data }) });
        execution = await ports.decisions.insertExecution({ id: randomUUID(), organizationId: org, decisionId: decision.id, revisionId: revision.id,
          revisionDigest: revision.digest, commandId: command.id, messageId: command.messageId, status: "pending", observedTaskState: null,
          observedAt: null, lastError: null, createdAt: now, updatedAt: now });
      }
      await this.record(ports, input.principal, request, { action: `decision.${input.outcome}`, targetId: decision.id, eventKey: `decision:${decision.id}`, ...(evidence ? { data: { ...evidence } } : {}) }, {
        taskId: request.taskId, subjectId: request.id, actorUserId: input.principal.userId,
        ...(input.outcome === "delegate" ? { kind: "approval.assigned", toMembershipId: input.delegateMembershipId } : { kind: "approval.decided", detail: input.outcome }) });
      return { kind: "decided", request: updated, decision, execution, replay: false };
    });
  }

  /** What may never be decided in a chat, however the press got here. The card was drawn by the same rule, and beside the same question of the agent; this is the check that counts. */
  private async checkChat(ports: DecisionPorts, { principal, outcome, evidence }: DecideInput, request: DecisionRequestRecord, revision: DecisionRevisionRecord, now: Date) {
    const { agent, signedInAt } = await ports.chat(request.organizationId, request.agentId, principal.membershipId);
    if (signInTooOld(signedInAt, now)) throw new DecisionError(SIGN_IN_TEXT, 403, "not_allowed");
    const refusal = evidence && (outcome === "approve" || outcome === "reject") ? chatRefusal({ request, action: revision.action, agent, question: await shownQuestion(ports.questions, request, revision, now) ?? null }) : "Decide this in Agent Taskbay.";
    if (refusal) throw new DecisionError(refusal, 403, "console_only");
  }

  /** Read-through correlation of the approved revision with command dispatch and the observed task state. */
  async refreshExecution(organizationId: string, decisionId: string) {
    return this.work.run(systemActor("execution-refresh"), async (ports) => {
      const execution = await ports.decisions.findExecutionByDecision(organizationId, decisionId);
      if (!execution) return undefined;
      const command = await ports.commands.findById(organizationId, execution.commandId);
      if (!command) return execution;
      const status = executionStatus(command.status);
      const now = this.clock.now();
      const result = command.resultJson as { localId?: string } | null;
      const task = status === "succeeded" && result?.localId ? await ports.facts.task(organizationId, result.localId) : undefined;
      if (status === execution.status && (task?.state ?? null) === execution.observedTaskState) return execution;
      const updated = await ports.decisions.updateExecution({ ...execution, status, lastError: command.lastError,
        observedTaskState: task?.state ?? execution.observedTaskState, observedAt: task ? now : execution.observedAt, updatedAt: now });
      const decision = await ports.decisions.decisionById(organizationId, decisionId);
      const request = decision && await ports.decisions.findRequest(organizationId, decision.requestId);
      if (request) await ports.freshen(organizationId, request.taskId);
      return updated;
    });
  }

  /**
   * One worker pass: expire overdue requests, supersede requests whose task has finished, and refresh deliveries
   * that are still in flight. Safe to run from several workers: each change re-checks state under the request lock.
   */
  async sweep(limit = 100) {
    const expired = await this.expireDue(limit);
    const now = this.clock.now();
    const superseded = await this.work.run(SWEEP, async (ports) => {
      let count = 0;
      for (const candidate of await ports.decisions.forFinishedTasks(limit)) {
        const locked = await ports.decisions.lockRequest(candidate.organizationId, candidate.id);
        if (!locked || !ACTIVE.includes(locked.status)) continue;
        const task = await ports.facts.task(locked.organizationId, locked.taskId);
        if (task && !finishedTask(task)) continue;
        await this.close(ports, locked, "superseded", now);
        count += 1;
      }
      return count;
    });
    // Warn once, shortly before an approval lapses, if it was open long enough for a warning to be useful.
    const warned = await this.work.run(SWEEP, async (ports) => {
      let count = 0;
      for (const candidate of await ports.decisions.dueForExpiryWarning(now, EXPIRY_WARNING_MS, limit)) {
        const locked = await ports.decisions.lockRequest(candidate.organizationId, candidate.id);
        if (!locked || !ACTIVE.includes(locked.status) || locked.expiresAt <= now) continue;
        await ports.decisions.markExpiryWarned(locked.id, now);
        await ports.notify(locked.organizationId, { kind: "approval.expiring", taskId: locked.taskId, subjectId: locked.id });
        count += 1;
      }
      return count;
    });
    const since = new Date(now.getTime() - EXECUTION_WATCH_MS);
    const unsettled = await this.work.run(SWEEP, (ports) => ports.decisions.unsettledExecutions(since, limit));
    let refreshed = 0;
    for (const execution of unsettled) {
      const before = `${execution.status}|${execution.observedTaskState}`;
      const after = await this.refreshExecution(execution.organizationId, execution.decisionId);
      if (after && `${after.status}|${after.observedTaskState}` !== before) refreshed += 1;
    }
    return { expired, superseded, refreshed, warned };
  }

  /** Expires open requests whose deadline passed. Workers call this; reviewers also discover expiry on decide. */
  async expireDue(limit = 100) {
    const now = this.clock.now();
    return this.work.run(SWEEP, async (ports) => {
      let expired = 0;
      for (const due of await ports.decisions.dueForExpiry(now, limit)) {
        const locked = await ports.decisions.lockRequest(due.organizationId, due.id);
        if (!locked || !ACTIVE.includes(locked.status) || locked.expiresAt > now) continue;
        await this.close(ports, locked, "expired", now);
        expired += 1;
      }
      return expired;
    });
  }
}

export async function loadDecisionDetail(ports: Pick<DecisionPorts, "decisions">, organizationId: string, id: string) {
  const request = await ports.decisions.findRequest(organizationId, id);
  if (!request) return undefined;
  const [revisions, decisions] = await Promise.all([ports.decisions.revisions(organizationId, id), ports.decisions.decisions(organizationId, id)]);
  const executions = (await Promise.all(decisions.map((decision) => ports.decisions.findExecutionByDecision(organizationId, decision.id))))
    .filter((execution): execution is DecisionExecutionRecord => Boolean(execution));
  return { request, revisions, decisions, executions };
}
