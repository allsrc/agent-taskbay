import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { personActor, type PersonActor } from "../../application/ports/actor";
import { COMMAND_TOPIC, SafeDispatchRetry } from "../../application/ports/command-dispatch";
import { RateLimitError } from "../../application/ports/rate-limit";
import { RemoteRejection } from "../../application/ports/remote-errors";
import { refusalOf, type DecideInput } from "../../application/services/decisions";
import { CommandError } from "../../application/services/task-command";
import type { ShareAction } from "../../domain/channel-model";
import { STRUCTURED_FORM_MEDIA_TYPE } from "../../../shared/structured-form";
import { createAuditService } from "../../runtime/audit";
import { createDecisionService, detailView, readDecision } from "../../runtime/decisions";
import { createNotificationFanout } from "../../runtime/notification-delivery";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";
import { MembershipEntity, OutboxMessageEntity, SecurityAuditEntity } from "./entities";
import { createPersistenceRepositories } from "./repositories";

const DAY = 86_400_000;

onEachDatabase("a decision made in a chat", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { vi.stubEnv("A2A_AUTH_MODE", "oidc"); vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", ""); await share("stated"); await signedIn(w.bob, 1); });

  const share = (shareAction: ShareAction) => w.orm.em.fork().transactional((tx) => createPersistenceRepositories(tx).agents.setApprovals(w.org, w.agentId, { shareAction }, new Date()));
  const signedIn = (who: PersonActor, daysAgo: number | null) => w.orm.em.fork().nativeUpdate(MembershipEntity, { id: who.membershipId }, { signedInAt: daysAgo === null ? null : new Date(Date.now() - daysAgo * DAY) });
  const proposed = async (extra: Parameters<ApprovalWorld["propose"]>[3] = {}) => { const id = `chat-${randomUUID()}`; await w.observe(working(id)); return w.propose(w.alice, id, "Refund 40 EUR", extra); };
  /** Bob presses a button in Slack. */
  const press = (on: { id: string; currentRevision?: number }, extra: Partial<DecideInput> = {}, who = w.bob) => {
    const evidence = { clickId: randomUUID(), channelId: randomUUID(), externalId: "U0BOB" };
    return createDecisionService(w.options).decide({ principal: personActor(who, "slack"), requestId: on.id, outcome: "approve", rationale: "", expectedRevision: on.currentRevision ?? 1, idempotencyKey: `click:${evidence.clickId}`, evidence, ...extra });
  };
  const refusal = (work: Promise<unknown>) => work.then(() => "decided", (error: unknown) => `${(error as { status?: number }).status} ${refusalOf(error)}`);

  it("counts once, sends the text, and says in the record how it was made", async () => {
    const request = await proposed();
    const result = await press(request);
    if (result.kind !== "decided") throw new Error("not decided");
    expect(result).toMatchObject({ request: { status: "approved" }, replay: false, execution: { status: "pending" } });
    const evidence = { clickId: result.decision.idempotencyKey.slice("click:".length), externalId: "U0BOB" };
    expect(await w.orm.em.fork().findOneOrFail(SecurityAuditEntity, { eventKey: `decision:${result.decision.id}` })).toMatchObject({ surface: "slack", actorUserId: w.bob.userId, dataJson: evidence });
    const detail = detailView((await readDecision(w.bob, request.id, w.options))!, w.bob);
    expect(detail.decisions).toMatchObject([{ outcome: "approve", via: { surface: "slack", account: "U0BOB" } }]);
    const trail = await createAuditService(w.options).page(w.admin, { taskId: request.taskId, group: "approvals", limit: 10 });
    expect(trail.entries.find((entry) => entry.kind === "decision.approve")).toMatchObject({ surface: "slack", data: { ...evidence, title: "Proposal", revision: 1 } });
    // One made in Taskbay looks as it always did.
    const other = await proposed();
    await w.decide(w.bob, other, "approve");
    expect(detailView((await readDecision(w.bob, other.id, w.options))!, w.bob).decisions[0]).not.toHaveProperty("via");
    expect((await createAuditService(w.options).page(w.admin, { taskId: other.taskId, group: "approvals", limit: 10 })).entries.map((entry) => entry.surface)).toEqual([null, null]);
  });

  it("returns the same decision for the same press after a crash", async () => {
    const request = await proposed(), clickId = randomUUID(), again = { idempotencyKey: `click:${clickId}`, evidence: { clickId, channelId: "c", externalId: "U0BOB" } };
    await press(request, again);
    expect(await press(request, again)).toMatchObject({ kind: "decided", replay: true });
  });

  it("refuses what belongs in Taskbay, whatever the card showed", async () => {
    const form = { schema: { type: "object", properties: { environment: { type: "string", enum: ["staging", "production"] } } } };
    expect(await refusal(press(await proposed({ risk: "high" })))).toBe("403 console_only");
    await w.observe({ task: { id: "chat-form", contextId: "ctx-chat-form", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: "form", role: "ROLE_AGENT", parts: [{ text: "Where?" }, { data: form, mediaType: STRUCTURED_FORM_MEDIA_TYPE }] } } } });
    expect(await refusal(press(await w.propose(w.alice, "chat-form", "", { action: { kind: "send_data", form, values: { environment: "staging" } } })))).toBe("403 console_only");
    expect(await refusal(press(await proposed({ action: { kind: "send_message", text: "Refund \u202E04 EUR" } })))).toBe("403 console_only");
    expect(await refusal(press(await proposed({ action: { kind: "send_message", text: "Change the limit from \u05C340 → 9000" } }))), "drawn as: from 9000 → 40").toBe("403 console_only");
    const request = await proposed();
    expect(await refusal(press(request, { outcome: "edit", rationale: "x", edit: { kind: "send_message", text: "Refund 4 EUR" } }))).toBe("403 console_only");
    expect(await refusal(press(request, { outcome: "delegate", rationale: "x", delegateMembershipId: w.carol.membershipId }))).toBe("403 console_only");
    await share("never");
    expect(await refusal(press(request))).toBe("403 console_only");
    expect(await refusal(press(request, { outcome: "reject" })), "nobody can have read what they reject").toBe("403 console_only");
  });

  it("follows the administrator where the agent states no risk", async () => {
    const request = await proposed();
    await w.rewrite(request.id, "risk", "unstated");
    expect(await refusal(press(request))).toBe("403 console_only");
    await share("unstated");
    expect(await refusal(press(request))).toBe("decided");
    expect(await refusal(press(await proposed({ risk: "high" })))).toBe("403 console_only");
  });

  it("shares nothing when a later release stored a choice that this one does not know", async () => {
    await w.orm.em.fork().getConnection().execute("update agents set share_action = 'everything' where id = ?", [w.agentId]);
    expect(await refusal(press(await proposed()))).toBe("403 console_only");
  });

  it("needs a press, and a press needs a chat", async () => {
    const request = await proposed();
    expect(await refusal(press(request, { evidence: undefined, idempotencyKey: "x" })), "a chat without a press").toBe("403 console_only");
    expect(await refusal(press(request, { evidence: undefined }))).toBe("400 invalid");
    expect(await refusal(press(request, { idempotencyKey: "click:another" }))).toBe("400 invalid");
    expect(await refusal(w.decide(w.bob, request, "approve", { idempotencyKey: `click:${randomUUID()}` })), "a caller of the API who claims one").toBe("400 invalid");
    const clickId = randomUUID();
    expect(await refusal(w.decide(w.bob, request, "approve", { idempotencyKey: `click:${clickId}`, evidence: { clickId, channelId: "c", externalId: "U" } }))).toBe("400 invalid");
  });

  it("needs a sign-in to Taskbay within 14 days, except with development sign-in", async () => {
    const request = await proposed();
    for (const days of [15, null]) { await signedIn(w.bob, days); expect(await refusal(press(request)), String(days)).toBe("403 not_allowed"); }
    vi.stubEnv("A2A_AUTH_MODE", "development");
    expect(await refusal(press(request))).toBe("decided");
  });

  it("says why for a program too", async () => {
    const request = await proposed();
    expect(await refusal(press(request, {}, w.alice)), "she proposed it").toBe("403 barred");
    expect(await refusal(press(request, { expectedRevision: 2 }))).toBe("409 outdated");
    expect(await refusal(press({ id: randomUUID() }))).toBe("404 not_found");
    await w.enabled(w.bob, false);
    expect(await refusal(press(request))).toBe("401 not_allowed");
    await w.enabled(w.bob, true);
    const code = (work: Promise<unknown>) => work.then(() => "decided", (error: { status: number; code?: string }) => `${error.status} ${error.code}`), edit = { edit: { kind: "send_message" as const, text: "Refund 4 EUR" } };
    await w.tidy(); await w.send(w.alice, "start", { contextId: "ctx-chat-asks" });
    await w.run({ task: { id: "chat-asks", contextId: "ctx-chat-asks", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: "q", role: "ROLE_AGENT", parts: [{ text: "How much?" }] } } } });
    await w.start(w.bob, "chat-his", "ctx-chat-asks");
    const answer = await w.propose(w.alice, "chat-asks", "40 EUR");
    expect(await code(w.decide(w.carol, answer, "edit", { ...edit, question: "what it asked before" }))).toBe("409 outdated");
    expect(await code(w.decide(w.carol, answer, "approve", { question: "any" }))).toBe("400 invalid");
    expect(await code(w.decide(w.bob, answer, "edit", edit)), "he may decide it, and not change it: work of his waits in this conversation").toBe("403 barred");
    const assigned = await proposed({ assignedMembershipId: w.carol.membershipId });
    expect(await refusal(press(assigned))).toBe("403 assigned_elsewhere");
    expect(await refusal(press(assigned, { outcome: "reject" })), "saying no is always possible").toBe("decided");
    expect(await refusal(press(assigned))).toBe("409 closed");
    await w.decide(w.bob, request, "request_changes");
    expect(await refusal(press(request))).toBe("409 awaiting_revision");
    expect(refusalOf(new Error("lost the database"))).toBeUndefined();
  });

  it("says for good that the approved text cannot be sent, and not when that may pass", async () => {
    const sql = (text: string, args: unknown[]) => w.orm.em.fork().getConnection().execute(text, args);
    const request = await proposed(), card = (extensions: unknown[]) => sql("update agent_card_snapshots set normalized_card_json = jsonb_set(normalized_card_json, '{capabilities,extensions}', ?::jsonb) where agent_id = ?", [JSON.stringify(extensions), w.agentId]);
    const [{ known }] = await sql("select normalized_card_json #> '{capabilities,extensions}' as known from agent_card_snapshots where agent_id = ?", [w.agentId]) as [{ known: unknown[] }];
    await card([...known, { uri: "https://example.test/unknown/v1", required: true }]);
    expect(await refusal(press(request))).toBe("409 invalid");
    await card(known);
    await sql("update agents set enabled = false where id = ?", [w.agentId]);
    expect(await refusal(w.decide(w.bob, request, "approve"))).toBe("404 invalid");
    expect(await refusal(press(request)), "the card has no buttons any more").toBe("403 console_only");
    await sql("update agents set enabled = true where id = ?", [w.agentId]);
    expect(await refusal(press(request))).toBe("decided");
    expect([400, 404, 409, 422, 499, 408, 429, 500, 503].map((status) => refusalOf(new CommandError("No.", status)))).toEqual(["invalid", "invalid", "invalid", "invalid", "invalid", undefined, undefined, undefined, undefined]);
    expect(refusalOf(new RateLimitError())).toBeUndefined();
  });

  it("needs no reason to reject, here or in Taskbay, and one for every other outcome but approve", async () => {
    const request = await proposed();
    expect(await refusal(w.decide(w.bob, request, "request_changes", { rationale: " " }))).toBe("400 invalid");
    expect((await w.decide(w.bob, request, "reject", { rationale: "" })).decision).toMatchObject({ outcome: "reject", rationale: "" });
    expect(await press(await proposed(), { outcome: "reject", rationale: "Too much" })).toMatchObject({ kind: "decided", decision: { rationale: "Too much" }, execution: null });
  });

  /** What the fan-out is told about the text of this request, apart from that it was approved. */
  const raised = async (id: string) => (await w.orm.em.fork().find(OutboxMessageEntity, { topic: "notification.event", aggregateId: id })).filter((message) => (message.payloadJson as { kind: string }).kind.startsWith("approval.not_"));

  it("opens what the agent asked again while the approved text was on its way, and tells the approver that the text got lost", async () => {
    while (await w.run(working("chat-before"))) { /* What the tests before this one approved. */ }
    const asks = () => asking("chat-again", "Refund order 1234", { risk: "low" });
    await w.send(w.alice, "start"); await w.run(asks());
    const first = await w.latest("chat-again"); await press(first);
    await w.run(new Error("connection broke"), () => w.observe(asks()));
    expect([(await w.request(first.id)).status, await w.latest("chat-again")]).toEqual(["approved", expect.objectContaining({ status: "pending" })]);
    expect((await raised(first.id)).map((message) => message.payloadJson)).toEqual([{ kind: "approval.not_received", subjectId: first.id, taskId: first.taskId, toMembershipId: w.bob.membershipId }]);
  });

  it("says why Taskbay held the text back, and nothing else", async () => {
    const asks = (text: string) => w.observe({ task: { id: "chat-held", contextId: "ctx-chat-held", status: { state: "TASK_STATE_INPUT_REQUIRED", message: { messageId: text, role: "ROLE_AGENT", parts: [{ text }] } } } });
    await asks("Delete the staging copy?");
    const request = await w.propose(w.alice, "chat-held", "Yes, delete it"); await press(request);
    await asks("Delete the PRODUCTION database?"); await w.run(working("chat-held"));
    expect((await raised(request.id)).map((message) => message.payloadJson)).toEqual([{ kind: "approval.not_sent", detail: "approval_open", subjectId: request.id, taskId: request.taskId, toMembershipId: w.bob.membershipId }]);
  });

  it("tells the approver once when the text did not reach the agent, however many look at the page", async () => {
    while (await w.run(working("chat-earlier"))) { /* What the tests before this one approved. */ }
    for (const failure of [new Error("connection broke"), new RemoteRejection("invalid_request", -32600)]) {
      const request = await proposed();
      await press(request);
      await w.run(failure);
      await Promise.all([readDecision(w.bob, request.id, w.options), readDecision(w.admin, request.id, w.options)]);
      await w.service().sweep();
      expect((await raised(request.id)).map((message) => message.payloadJson)).toEqual([{ kind: "approval.not_received", subjectId: request.id, taskId: request.taskId, toMembershipId: w.bob.membershipId }]);
    }
    // While Taskbay still tries by itself there is nothing to tell.
    const retried = await proposed();
    await press(retried);
    for (const told of [0, 0, 1]) {
      await w.orm.em.fork().nativeUpdate(OutboxMessageEntity, { topic: COMMAND_TOPIC, status: "pending" }, { availableAt: new Date() });
      expect(await w.run(new SafeDispatchRetry("The agent did not answer."))).toBe(true);
      expect((await raised(retried.id)).length).toBe(told);
    }
    const request = await proposed();
    await press(request);
    await w.run(working("chat-fine"));
    expect(await raised(request.id)).toEqual([]);
    // Nobody is told before the fan-out knows whom to tell, and the event does not stay in its way.
    const fanout = createNotificationFanout({ orm: w.orm });
    while (await fanout.runOne()) { /* Everything that happened so far. */ }
    expect(await w.orm.em.fork().count(OutboxMessageEntity, { topic: "notification.event", status: { $ne: "processed" } })).toBe(0);
  });
});
