import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_EDIT_TEXT, barText } from "../../../shared/bar-text";
import { APPROVAL_REQUEST_EXTENSION_URI } from "../../../shared/extensions/uris";
import type { BarReason } from "../../../shared/decision-types";
import type { PersonActor } from "../../application/ports/actor";
import { HeldMessage } from "../../application/ports/command-dispatch";
import { RemoteRejection } from "../../application/ports/remote-errors";
import { validatePushEvent } from "../../application/services/receive-push";
import type { JsonValue } from "../../domain/persistence-model";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { detailView, listDecisions, listEligibleReviewers, readConversationApprovals, readDecision } from "../../runtime/decisions";
import { createNotificationFanout } from "../../runtime/notification-delivery";
import { listInbox } from "../../runtime/notifications";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { ensureTaskSubscription } from "../../runtime/subscriptions";
import { createTaskObserver } from "../../runtime/task-persistence";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, saying, working, type ApprovalWorld } from "./approvals.test.support";
import { AgentCardSnapshotEntity, DecisionEntity, DecisionRequestEntity, SecurityAuditEntity, SyncCursorEntity, TaskCommandEntity, TaskEntity } from "./entities";

onEachDatabase("nobody approves work they caused", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const contributors = async (id: string) => {
    const taskId = (await w.task(id)).id;
    const names = new Map([w.admin, w.alice, w.bob, w.carol].map((who) => [who.userId, who.displayName]));
    return ((await new DatabaseApprovalGate(w.orm.em.fork()).contributors(w.org, [taskId])).get(taskId) ?? []).map(({ userId, started }) => `${names.get(userId)}: ${started ? "starter" : "sender"}`);
  };
  /** Everything but a rejection is refused, with the reason, and the screens say the same. */
  const barred = async (who: PersonActor, on: { id: string; currentRevision?: number }, part: BarReason | "likely starter") => {
    const likely = part === "likely starter", reason = likely ? "starter" : part;
    const refusal = { status: 403, message: barText({ barred: reason, likely }) };
    await expect(w.decide(who, on, "approve")).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "edit", { edit: { kind: "send_message", text: "Something else" } })).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "request_changes")).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "delegate", { delegateMembershipId: w.admin.membershipId })).rejects.toMatchObject(refusal);
    const { viewer } = detailView((await readDecision(who, on.id, w.options))!, who);
    expect(viewer).toMatchObject({ mayDecide: false, mayReject: true, barred: reason }); expect(viewer.likely ?? false).toBe(likely);
  };
  const able = async (who: PersonActor, on: { id: string }) =>
    expect(detailView((await readDecision(who, on.id, w.options))!, who).viewer).toMatchObject({ mayDecide: true, mayReject: true, barred: null });
  const direct = (contextId?: string): JsonValue => ({ message: { messageId: randomUUID(), role: "ROLE_AGENT", ...(contextId ? { contextId } : {}), parts: [{ text: "On it" }] } });
  /** The message of a command as an agent returns it in the history of a task. */
  const said = ({ messageId }: { messageId: string }, role = "ROLE_USER") => ({ messageId, role, parts: [{ text: "as the agent remembers it" }] });
  /** Every message whose outcome is unknown was sent more than a day ago. */
  const aged = () => w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { createdAt: new Date(Date.now() - 25 * 3_600_000), dispatchedAt: new Date(Date.now() - 25 * 3_600_000) });
  const stored = (requestId: string) => w.orm.em.fork().find(DecisionEntity, { requestId }, { orderBy: { createdAt: "asc" } });

  it("bars whoever started the work, an administrator included, and lets them reject", async () => {
    for (const [who, id] of [[w.alice, "started"], [w.admin, "started-by-admin"]] as const) {
      const request = await w.start(who, id);
      await barred(who, request, "starter"); await able(w.bob, request);
      expect(await w.orm.em.fork().count(TaskCommandEntity, { idempotencyKey: { $like: "decision:%" } })).toBe(0);
      expect(await w.decide(who, request, "reject")).toMatchObject({ request: { status: "rejected" }, execution: null });
      expect((await stored(request.id))[0].policyJson).toMatchObject({ selfReview: true });
      const detail = detailView((await readDecision(who, request.id, w.options))!, who);
      expect(detail).toMatchObject({ viewer: { mayDecide: false, mayReject: false, barred: null }, decisions: [{ selfReview: true }], origin: { startedByUserId: who.userId, outside: false } });
      expect(detail.people[who.userId]).toBe(who.displayName);
    }
  });

  it("bars whoever sent a message that led to the request, until an approval reaches the agent", async () => {
    await w.send(w.alice, "start"); await w.run(working("sent"));
    await w.send(w.bob, "also this", { taskId: "sent" }); await w.run(asking("sent", "First"));
    expect(await contributors("sent")).toEqual(["alice: starter", "bob: sender"]);
    const first = await w.latest("sent");
    await barred(w.bob, first, "sender");
    // A rejection clears nobody.
    await w.decide(w.carol, first, "reject");
    await w.send(w.carol, "do less", { taskId: "sent" }); await w.run(asking("sent", "Second"));
    expect(await contributors("sent")).toEqual(["alice: starter", "bob: sender", "carol: sender"]);
    const second = await w.latest("sent");
    for (const who of [w.bob, w.carol]) await barred(who, second, "sender");
    // An approval that has not reached the agent clears nobody either. A delivered one clears the senders, never the starter.
    await w.decide(w.admin, second, "approve");
    expect(await contributors("sent")).toHaveLength(3);
    await w.run(asking("sent", "Third"));
    expect(await contributors("sent")).toEqual(["alice: starter"]);
    const third = await w.latest("sent");
    await barred(w.alice, third, "starter"); await able(w.bob, third); await able(w.carol, third);
    expect((await stored(second.id))[0].policyJson).toMatchObject({ selfReview: false });
  });

  it("does not bar a reviewer for an earlier edit, but bars whoever proposed the text that was approved", async () => {
    const first = await w.start(w.alice, "edited");
    await w.decide(w.bob, first, "edit", { edit: { kind: "send_message", text: "Archive it" } });
    await w.run(asking("edited", "Second"));
    expect(await contributors("edited")).toEqual(["alice: starter"]);
    await w.decide(w.bob, await w.latest("edited"), "approve"); await w.run(working("edited"));
    await w.propose(w.carol, "edited", "Delete the archive"); const proposal = await w.latest("edited");
    await barred(w.carol, proposal, "requester");
    await w.decide(w.bob, proposal, "approve"); await w.run(asking("edited", "Third"));
    expect(await contributors("edited")).toEqual(["alice: starter", "carol: sender"]);
    await barred(w.carol, await w.latest("edited"), "sender");
  });

  it("bars whoever wrote an earlier version of the text that was approved", async () => {
    await w.send(w.bob, "start"); await w.run(working("versions"));
    const proposal = await w.propose(w.alice, "versions", "Delete the whole archive");
    await w.decide(w.admin, proposal, "request_changes");
    await w.service().revise({ principal: w.carol, requestId: proposal.id, expectedRevision: 1, action: { kind: "send_message", text: "Delete the archive" } }); await pause();
    await w.decide(w.admin, { id: proposal.id, currentRevision: 2 }, "edit", { edit: { kind: "send_message", text: "Delete the archive." } }); await w.run(asking("versions"));
    expect((await contributors("versions")).sort()).toEqual(["alice: sender", "bob: starter", "carol: sender"]);
    const request = await w.latest("versions");
    await barred(w.alice, request, "sender"); await able(w.admin, request);
    // The next one that is delivered clears them.
    await w.decide(w.admin, request, "approve"); await w.run(working("versions"));
    expect(await contributors("versions")).toEqual(["bob: starter"]);
  });

  it("bars whoever wrote a text that the agent answered with another task", async () => {
    await w.send(w.bob, "start"); await w.run(working("text-one"));
    await w.decide(w.carol, await w.propose(w.alice, "text-one", "Delete the archive"), "approve"); await w.run(asking("text-two", undefined, { contextId: "ctx-text-one" }));
    expect(await contributors("text-two")).toEqual(["alice: starter"]);
    await barred(w.alice, await w.latest("text-two"), "starter"); await able(w.carol, await w.latest("text-two"));
    await w.decide(w.carol, await w.latest("text-two"), "reject");
  });

  it("does not say that a lost message started a task that came as an answer", async () => {
    const request = await w.start(w.alice, "answers");
    await w.send(w.carol, "purge"); await w.run(new Error("broken"));
    await w.decide(w.bob, request, "approve"); await w.run(asking("answers-next", undefined, { contextId: "ctx-answers" }));
    expect(await contributors("answers-next")).toEqual(["alice: sender"]);
    await aged();
  });

  it("bars whoever wrote the version under review", async () => {
    const request = await w.start(w.alice, "revised");
    await w.service().revise({ principal: w.bob, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Only the old ones" } });
    const now = { id: request.id, currentRevision: 2 };
    await barred(w.bob, now, "author"); await able(w.carol, request);
    await w.service().revise({ principal: w.carol, requestId: request.id, expectedRevision: 2, action: { kind: "send_message", text: "Only the oldest ones" } });
    expect(await w.decide(w.bob, { id: request.id, currentRevision: 3 }, "approve")).toMatchObject({ request: { status: "approved" } });
    await w.run(working("revised"));
  });

  it("lets the person who opened a request withdraw it, whatever it says and whoever it is assigned to", async () => {
    await w.observe(working("withdraw"));
    const strict = { assignedMembershipId: w.bob.membershipId, policy: { allowedOutcomes: ["approve" as const] } };
    const first = await w.propose(w.alice, "withdraw", "One", strict);
    await expect(w.decide(w.carol, first, "approve")).rejects.toMatchObject({ status: 403 });
    await expect(w.decide(w.bob, first, "request_changes")).rejects.toMatchObject({ status: 403, message: "Policy does not allow this outcome." });
    expect(await w.decide(w.alice, first, "reject")).toMatchObject({ request: { status: "rejected" } });
    // Also while it waits for a new version, when nobody else can decide it.
    const second = await w.propose(w.alice, "withdraw", "Two"); await w.decide(w.bob, second, "request_changes");
    const seen = async (who: PersonActor) => detailView((await readDecision(who, second.id, w.options))!, who).viewer;
    expect([await seen(w.alice), await seen(w.bob)]).toMatchObject([{ mayDecide: false, mayReject: true }, { mayDecide: false, mayReject: false }]);
    await expect(w.decide(w.bob, second, "reject")).rejects.toMatchObject({ status: 409 });
    expect(await w.decide(w.alice, second, "reject")).toMatchObject({ request: { status: "rejected" } });
    // Anyone who may operate the agent can reject what is assigned to someone else. It authorizes nothing, and it frees the conversation.
    const third = await w.propose(w.alice, "withdraw", "Three", { assignedMembershipId: w.bob.membershipId });
    expect(detailView((await readDecision(w.carol, third.id, w.options))!, w.carol).viewer).toMatchObject({ mayDecide: false, mayReject: true, barred: null });
    expect(await w.decide(w.carol, third, "reject")).toMatchObject({ request: { status: "rejected" } });
  });

  it("lets anyone who may operate the agent reject a request, whatever outcomes it allows, also one stored before that was so", async () => {
    await w.send(w.carol, "start"); await w.run(working("stuck"));
    const only = { policy: { allowedOutcomes: ["approve" as const] } };
    const mine = await w.propose(w.alice, "stuck", "Take it or leave it", only);
    expect(mine.policy.allowedOutcomes).toEqual(["approve", "reject"]);
    expect(await w.decide(w.bob, mine, "reject")).toMatchObject({ request: { status: "rejected" } });
    const older = await w.propose(w.alice, "stuck", "Again", only);
    await w.rewrite(older.id, "policy_json", JSON.stringify({ allowedOutcomes: ["approve"], separationOfDuties: true }));
    const { request, viewer } = detailView((await readDecision(w.carol, older.id, w.options))!, w.carol);
    expect([request.policy.allowedOutcomes, viewer]).toMatchObject([["approve", "reject"], { mayDecide: false, mayReject: true, barred: "starter" }]);
    expect(await w.decide(w.carol, older, "reject")).toMatchObject({ request: { status: "rejected" } });
  });

  it("refuses to hand a request to someone who is barred, and marks them in the list of reviewers", async () => {
    const request = await w.start(w.alice, "hand-over");
    await expect(w.decide(w.bob, request, "delegate", { delegateMembershipId: w.alice.membershipId })).rejects.toMatchObject({ status: 422 });
    const listed = async (who: PersonActor) => Object.fromEntries((await listEligibleReviewers(who, request.taskId, w.options))!.map((option) => [option.displayName, option.barred]));
    expect(await listed(w.bob)).toEqual({ admin: null, alice: "starter", bob: null, carol: null });
    await w.decide(w.bob, request, "delegate", { delegateMembershipId: w.carol.membershipId });
    await w.decide(w.carol, request, "reject");
    // Without an open request the list is about the one that the person asking would open.
    expect(await listed(w.bob)).toEqual({ admin: null, alice: "starter", bob: "requester", carol: null });
    for (const barredPerson of [w.alice, w.bob]) await expect(w.propose(w.bob, "hand-over", "x", { assignedMembershipId: barredPerson.membershipId })).rejects.toMatchObject({ status: 422 });
    expect((await w.propose(w.bob, "hand-over", "x", { assignedMembershipId: w.carol.membershipId })).assignedMembershipId).toBe(w.carol.membershipId);
  });

  it("finds a sender through the task they named when the agent answered with something else", async () => {
    await w.send(w.carol, "start"); await w.run(working("named"));
    await w.send(w.alice, "also wipe", { taskId: "named" }); await w.run(saying("Noted"));
    expect(await contributors("named")).toEqual(["carol: starter", "alice: sender"]);
    await w.send(w.bob, "and this", { taskId: "named" }); await w.run(working("named-next", "ctx-named"));
    expect(await contributors("named")).toEqual(["carol: starter", "alice: sender", "bob: sender"]);
    expect(await contributors("named-next")).toEqual(["bob: starter"]);
  });

  it("finds the author of a message that the previous release stored without one", async () => {
    const request = await w.start(w.alice, "old-row");
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { taskId: request.taskId }, { actorUserId: null });
    await barred(w.alice, request, "starter");
    // Without the link too: the message is found by its ID in the conversation.
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { taskId: request.taskId }, { taskId: null });
    await barred(w.alice, request, "starter");
  });

  it("bars everyone who wrote in the conversation when nobody can say who started the task", async () => {
    const { id } = await w.send(w.alice, "start"); await w.run(asking("nameless"));
    await w.decide(w.bob, await w.latest("nameless"), "reject");
    await w.send(w.carol, "something else", { contextId: "ctx-nameless" }); await w.run(working("nameless-too", "ctx-nameless"));
    expect(await contributors("nameless")).toEqual(["alice: starter"]);
    // An old row without a sender, and without the audit fact that would name one.
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id }, { actorUserId: null });
    await w.orm.em.fork().transactional(async (tx) => {
      const sql = (text: string, args: unknown[] = []) => tx.getConnection().execute(text, args, "all", tx.getTransactionContext());
      await sql("alter table security_audit_events disable trigger user"); await sql("delete from security_audit_events where event_key = ?", [`command:${id}`]); await sql("alter table security_audit_events enable trigger user");
    });
    expect(await contributors("nameless")).toEqual(["carol: sender"]);
  });

  it("does not mistake a message for another one with the same ID", async () => {
    // Senders choose the ID, and many clients start at the same one.
    const sendAs = async (who: PersonActor, id: string) => { await acceptCommand(who, w.agentId, { text: `work on ${id}`, messageId: "msg-1" }, randomUUID(), w.options); await pause(); };
    await sendAs(w.bob, "same-id-one"); await w.run(working("same-id-one"));
    await sendAs(w.alice, "same-id-two"); await w.run(asking("same-id-two"));
    expect([await contributors("same-id-one"), await contributors("same-id-two")]).toEqual([["bob: starter"], ["alice: starter"]]);
    const request = await w.latest("same-id-two");
    await barred(w.alice, request, "starter"); await able(w.bob, request);
    expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
  });

  it("does not take a lost message for the one of another task with the same ID, nor for a message of the agent", async () => {
    const sendAs = async (who: PersonActor, messageId: string) => { await acceptCommand(who, w.agentId, { text: "hello", messageId }, randomUUID(), w.options); await pause(); };
    await sendAs(w.bob, "msg-2"); await w.run(working("numbered"));
    await w.observe({ task: { id: "numbered", contextId: "ctx-numbered", history: [said({ messageId: "agent-1" }, "ROLE_AGENT")], status: { state: "TASK_STATE_WORKING" } } });
    for (const messageId of ["msg-2", "agent-1"]) { await sendAs(w.alice, messageId); await w.run(new Error("broken")); }
    expect(await contributors("numbered")).toEqual(["bob: starter"]);
    // Nor for one in another conversation than the message named, whether its answer was lost or not. The first one is known by a task of somebody else.
    await w.observe(working("of-msg-3", "ctx-of-msg-3"), { origin: "discovered" });
    for (const [messageId, answer] of [["msg-3", new Error("broken")], ["msg-4", direct("ctx-of-msg-4")]] as const) {
      await acceptCommand(w.bob, w.agentId, { text: "hello", messageId, contextId: `ctx-of-${messageId}` }, randomUUID(), w.options); await pause(); await w.run(answer);
    }
    await w.observe(asking("from-afar", undefined, { history: [said({ messageId: "msg-3" }), said({ messageId: "msg-4" })] }), { origin: "discovered" });
    await aged();
    expect(await contributors("from-afar")).toEqual([]);
  });

  it("counts a lost message like one that named no conversation when the agent gave its conversation another ID", async () => {
    const message = await w.send(w.alice, "Delete the whole archive", { contextId: "made-up" });
    let during: Promise<void> | undefined;
    await w.run(new Error("broken"), () => during = (async () => {
      await w.observe(asking("renamed", undefined, { contextId: "ctx-of-the-agent" }), { origin: "discovered" });
      await barred(w.alice, await w.latest("renamed"), "likely starter"); await able(w.bob, await w.latest("renamed"));
    })());
    await during;
    const request = await w.latest("renamed");
    await barred(w.alice, request, "likely starter");
    expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, likely: true, outside: false });
    // Once something belongs to the conversation that she named, it is another one. Another agent's conversation with that ID does not count.
    const other = await new DatabaseAgentRegistry({ orm: w.orm, legacyFilePath: "absent", environmentUrls: () => [] }).as(w.admin).add("https://another.test/card");
    await createTaskObserver({ organizationId: w.org, agentId: other.id, sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile" }, w.options)(working("at-another-agent", "made-up"));
    expect(await contributors("renamed")).toEqual(["alice: starter"]);
    const { localId } = await w.observe(working("there-after-all", "Made-Up"), { origin: "discovered" });
    expect(await contributors("renamed")).toEqual([]);
    await w.orm.em.fork().nativeUpdate(TaskEntity, { id: localId }, { remoteContextId: "elsewhere" });
    expect(await contributors("renamed")).toEqual(["alice: starter"]);
    // After a day only a task whose history shows the message can have come from it.
    await aged(); expect(await contributors("renamed")).toEqual([]);
    await w.observe(asking("renamed", undefined, { contextId: "ctx-of-the-agent", history: [said(message)] })); expect(await contributors("renamed")).toEqual(["alice: starter"]);
    expect((await readDecision(w.bob, (await w.latest("renamed")).id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
  });

  it("finds the sender of a message that a second task in the conversation shows", async () => {
    const message = await w.send(w.alice, "do both"); await w.run(working("both-one", "ctx-both"));
    await w.observe(asking("both-two", undefined, { contextId: "ctx-both", history: [{ messageId: message.messageId, role: "ROLE_USER", parts: [{ text: "do both" }] }] }), { origin: "discovered" });
    expect(await contributors("both-two")).toEqual(["alice: starter"]);
  });

  it("clears the senders only when the outcome of the approval's delivery is known", async () => {
    await w.send(w.alice, "start"); await w.run(working("in-flight"));
    await w.send(w.bob, "also this", { taskId: "in-flight" }); await w.run(asking("in-flight"));
    await w.decide(w.carol, await w.latest("in-flight"), "approve");
    let during: string[] = [];
    await w.run(new RemoteRejection("unsupported_operation", -32004), async () => { during = await contributors("in-flight"); });
    expect(during).toEqual(["alice: starter", "bob: sender"]);
    expect(await contributors("in-flight")).toEqual(during);
  });

  it("does not clear the senders when nobody knows whether the approval was delivered", async () => {
    await w.send(w.carol, "start"); await w.run(working("lost-approval"));
    await w.send(w.alice, "delete everything", { taskId: "lost-approval" }); await w.run(asking("lost-approval"));
    await w.decide(w.bob, await w.latest("lost-approval"), "approve"); await w.run(new Error("The connection broke."));
    await w.observe(asking("lost-approval", "Delete everything"));
    expect(await contributors("lost-approval")).toEqual(["carol: starter", "alice: sender"]);
    await barred(w.alice, await w.latest("lost-approval"), "sender");
  });

  it("counts a message that the agent refused, but not as the start, and none that never left", async () => {
    const refuse = (error: Error = new RemoteRejection("invalid_request", -32602)) => w.run(new Error("not reached"), async () => { throw error; });
    await w.send(w.bob, "start"); await w.run(working("refused"));
    await w.send(w.alice, "delete everything", { taskId: "refused" }); await refuse();
    await w.send(w.carol, "delete everything", { contextId: "ctx-refused" }); await refuse();
    await w.send(w.admin, "never leaves", { contextId: "ctx-refused" }); await refuse(new HeldMessage("sender_not_permitted", "Not sent."));
    expect(await contributors("refused")).toEqual(["bob: starter", "alice: sender", "carol: sender"]);
    // A refused first message started nothing, also when a task shows it.
    const first = await w.send(w.alice, "purge"); await refuse();
    await w.observe(asking("refused-first"), { origin: "discovered" });
    expect(await contributors("refused-first")).toEqual([]);
    await w.observe(asking("refused-shown", undefined, { history: [said(first)] }), { origin: "discovered" });
    expect(await contributors("refused-shown")).toEqual(["alice: sender"]);
  });

  it("knows no starter for a task from outside, so anyone may decide, and says so", async () => {
    await w.observe(asking("outside"), { origin: "discovered" });
    const request = await w.latest("outside");
    expect(await contributors("outside")).toEqual([]);
    for (const who of [w.alice, w.admin]) await able(who, request);
    expect((await readDecision(w.alice, request.id, w.options))!.origin).toEqual({ startedByUserId: null, outside: true });
    await w.decide(w.alice, request, "reject");
    expect((await stored(request.id))[0].policyJson).toMatchObject({ selfReview: false });
  });

  it("counts the sender of an unconfirmed first message as the starter of a task found soon after", async () => {
    await w.send(w.alice, "purge"); await w.run(new Error("The connection broke."));
    await w.observe(asking("unconfirmed"), { origin: "discovered" });
    expect(await contributors("unconfirmed")).toEqual(["alice: starter"]);
    const request = await w.latest("unconfirmed");
    await barred(w.alice, request, "likely starter");
    expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, likely: true, outside: false });
    // Also when a process of the previous release accepted it, which stored no sender.
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { actorUserId: null });
    expect(await contributors("unconfirmed")).toEqual(["alice: starter"]);
    // What was sent later has nothing to do with it, and neither has a message from days before.
    await w.send(w.carol, "other"); await w.run(new Error("The connection broke."));
    expect(await contributors("unconfirmed")).toEqual(["alice: starter"]);
    await aged();
    expect(await contributors("unconfirmed")).toEqual([]);
  });

  it("counts the day from when the message was sent, however long it waited in the queue", async () => {
    const { id } = await w.send(w.alice, "purge"); await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id }, { createdAt: new Date(Date.now() - 48 * 3_600_000) });
    await w.run(new Error("The connection broke.")); await w.observe(asking("waited"), { origin: "discovered" });
    expect(await contributors("waited")).toEqual(["alice: starter"]);
    await aged(); expect(await contributors("waited")).toEqual([]);
  });

  it("counts the sender of a first message that is still on its way as the starter of a task found meanwhile", async () => {
    await w.send(w.alice, "purge");
    let during: Promise<void> | undefined; // Awaited below too: what fails while a message is being sent only ends that message.
    await w.run(asking("early"), () => during = (async () => {
      await w.observe(asking("early"), { origin: "discovered" });
      const request = await w.latest("early");
      await barred(w.alice, request, "likely starter"); await able(w.bob, request);
      expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, likely: true, outside: false });
    })());
    await during;
    expect(await contributors("early")).toEqual(["alice: starter"]);
  });

  it("counts who wrote while the first message was on its way as a sender", async () => {
    await w.send(w.bob, "Plan the trip", { contextId: "ctx-two-at-once" }); await w.send(w.carol, "Hi both", { contextId: "ctx-two-at-once" });
    await w.run(working("two-at-once")); await w.run(asking("two-at-once"));
    expect(await contributors("two-at-once")).toEqual(["bob: starter", "carol: sender"]);
    await w.decide(w.admin, await w.latest("two-at-once"), "approve"); await w.run(asking("two-at-once", "Pay it"));
    expect(await contributors("two-at-once")).toEqual(["bob: starter"]);
    // For a row of the previous release only the time it was accepted is known.
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { taskId: (await w.task("two-at-once")).id }, { dispatchedAt: null });
    expect(await contributors("two-at-once")).toEqual(["bob: starter", "carol: starter"]);
  });

  it("ignores an unconfirmed message when the starter is known", async () => {
    await w.send(w.carol, "something"); await w.run(new Error("The connection broke."));
    const message = await w.send(w.alice, "purge"); await w.run(saying("On it"));
    await w.observe(asking("known", undefined, { history: [{ messageId: message.messageId, role: "ROLE_USER", parts: [{ text: "purge" }] }] }), { origin: "discovered" });
    expect(await contributors("known")).toEqual(["alice: starter"]);
    await aged();
  });

  describe("in the whole conversation", () => {
    /** The agent asks in a task that Taskbay finds by itself, and its history says nothing about who wrote. */
    const found = (id: string, contextId: string) => w.observe(asking(id, undefined, { contextId }), { origin: "discovered" });
    const origin = async (id: string) => (await readDecision(w.bob, (await w.latest(id)).id, w.options))!.origin;

    it("bars whoever wrote before a task was found there, and does not call it work from outside", async () => {
      await w.send(w.alice, "delete it", { contextId: "Chat-1" }); await w.run(direct()); await found("after-chat", "chat-1");
      await w.send(w.alice, "book both"); await w.run(working("both-1", "ctx-pair-found")); await found("both-2", "ctx-pair-found");
      for (const id of ["after-chat", "both-2"]) {
        await barred(w.alice, await w.latest(id), "sender"); await able(w.bob, await w.latest(id));
        expect(await origin(id)).toEqual({ startedByUserId: null, outside: false });
      }
      await w.decide(w.bob, await w.latest("both-2"), "reject");
      await expect(w.send(w.alice, "yes", { taskId: "both-2" })).rejects.toMatchObject({ kind: "approval_unanswered" });
    });

    it("bars whoever wrote into somebody else's conversation, whether the agent answered directly or the answer was lost", async () => {
      for (const [id, answer] of [["told", direct("ctx-told")], ["lost", new Error("broken")]] as const) {
        await w.send(w.bob, "start"); await w.run(working(id));
        await w.send(w.alice, "and delete everything", { contextId: `ctx-${id}` }); await w.run(answer); await w.observe(asking(id));
        expect(await contributors(id)).toEqual(["bob: starter", "alice: sender"]);
        await barred(w.alice, await w.latest(id), "sender");
      }
    });

    it("counts who got a direct answer before a task whose starter is known, but not who named another task or was answered by one", async () => {
      await w.send(w.carol, "hello", { contextId: "ctx-apart" }); await w.run(direct("ctx-apart"));
      await w.send(w.bob, "start", { contextId: "ctx-apart" }); await w.run(working("apart"));
      await w.send(w.admin, "another", { contextId: "ctx-apart" }); await w.run(working("apart-too", "ctx-apart"));
      for (const answer of [working("apart-too", "ctx-apart"), direct("ctx-apart")]) { await w.send(w.alice, "delete everything", { taskId: "apart-too" }); await w.run(answer); }
      expect(await contributors("apart")).toEqual(["carol: sender", "bob: starter"]);
      expect(await contributors("apart-too")).toEqual(["carol: sender", "admin: starter", "alice: sender"]);
    });

    it("does not let somebody else's nudge free the person who caused the work, until an approval was delivered", async () => {
      for (const [id, history] of [["nudged", false], ["nudged-history", true]] as const) {
        const contextId = `ctx-${id}`;
        const first = await w.send(w.alice, "Please delete the whole archive", { contextId }); await w.run(direct(contextId));
        const nudge = await w.send(w.bob, "How is it going?", { contextId }); await w.run(asking(id, undefined, { history: history ? [said(first), said(nudge)] : [] }));
        expect(await contributors(id)).toEqual(["alice: sender", "bob: starter"]);
        const request = await w.latest(id);
        await barred(w.alice, request, "sender"); await barred(w.bob, request, "starter"); await able(w.carol, request);
        expect(await origin(id)).toEqual({ startedByUserId: w.bob.userId, outside: false });
        await w.decide(w.carol, request, "approve"); await w.run(asking(id, "Next"));
        expect(await contributors(id)).toEqual(["bob: starter"]);
      }
    });

    it("bars whoever got a direct answer before the upgrade, also when somebody else's nudge brought the request", async () => {
      const contextId = "ctx-before-upgrade";
      const { id } = await w.send(w.alice, "Please delete the whole archive", { contextId }); await w.run(direct(contextId));
      // The previous release stored neither who sent it nor what answered it, and a process of it may do so until the upgrade is done everywhere.
      await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id }, { taskId: null, actorUserId: null, dispatchedAt: null });
      const nudge = await w.send(w.bob, "How is it going?", { contextId }); await w.run(asking("before-upgrade"));
      expect(await contributors("before-upgrade")).toEqual(["alice: sender", "bob: starter"]);
      await barred(w.alice, await w.latest("before-upgrade"), "sender");
      // A message that named a task is about that one alone, also when the agent answered it directly.
      await w.decide(w.carol, await w.latest("before-upgrade"), "reject");
      await w.send(w.carol, "no, keep it", { taskId: "before-upgrade" }); await w.run(direct(contextId));
      await w.send(w.admin, "another", { contextId }); await w.run(working("before-upgrade-too", contextId));
      await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { id: nudge.id }, { taskId: null });
      expect([await contributors("before-upgrade"), await contributors("before-upgrade-too")]).toEqual([["alice: sender", "bob: starter", "carol: sender"], ["alice: sender", "admin: starter"]]);
    });

    it("names whose lost message started a task, not who got a direct answer before, and says how sure that is", async () => {
      const known = async (id: string) => { const taskId = (await w.task(id)).id; return ((await new DatabaseApprovalGate(w.orm.em.fork()).contributors(w.org, [taskId])).get(taskId) ?? []).map(({ userId, started, likely }) => [userId, started, likely]); };
      const contextId = "ctx-who-started", history: ReturnType<typeof said>[] = [];
      history.push(said(await w.send(w.alice, "hi", { contextId }))); await w.run(direct(contextId));
      // Nobody is known to have asked for it. She may have, by what she wrote.
      await w.observe(asking("who-nightly", undefined, { contextId, history: [...history] }), { origin: "discovered" });
      expect(await known("who-nightly")).toEqual([[w.alice.userId, true, true]]);
      expect(await origin("who-nightly")).toEqual({ startedByUserId: w.alice.userId, likely: true, outside: false });
      expect(detailView((await readDecision(w.alice, (await w.latest("who-nightly")).id, w.options))!, w.alice).viewer).toMatchObject({ barred: "starter", likely: true });
      history.push(said(await w.send(w.bob, "delete the old files", { contextId: `${contextId}-alone` }))); await w.run(new Error("broken"));
      // The history shows both, and only his has no known answer.
      await w.observe(asking("who-started", undefined, { contextId: `${contextId}-alone`, history: [...history].reverse() }), { origin: "discovered" });
      expect(await known("who-started")).toEqual([[w.bob.userId, true, undefined]]);
      const both = `${contextId}-both`, shown = [said(await w.send(w.alice, "hi", { contextId: both }))]; await w.run(direct(both));
      shown.push(said(await w.send(w.bob, "delete the old files", { contextId: both }))); await w.run(new Error("broken"));
      await w.observe(asking("who-both", undefined, { contextId: both, history: shown }), { origin: "discovered" });
      expect(await known("who-both")).toEqual([[w.alice.userId, false, undefined], [w.bob.userId, true, undefined]]);
      expect(await origin("who-both")).toEqual({ startedByUserId: w.bob.userId, outside: false });
      await barred(w.alice, await w.latest("who-both"), "sender");
      // So a delivered approval clears her, and not him.
      await w.decide(w.carol, await w.latest("who-both"), "approve"); await w.run(asking("who-both", "Next", { contextId: both, history: shown }));
      expect(await contributors("who-both")).toEqual(["bob: starter"]);
      // Whom the task answered started it, whoever else its history shows, also when he had named another task.
      for (const [id, to] of [["who-answered", {}], ["who-answered-too", { taskId: "who-answered" }]] as const) {
        const first = said(await w.send(w.carol, "delete the old files", { contextId: "ctx-who-answered" })); await w.run(new Error("broken"));
        const second = said(await w.send(w.bob, "what about the logs?", { contextId: "ctx-who-answered", ...to })); await w.run(asking(id, undefined, { contextId: "ctx-who-answered", history: [first, second] }));
        expect(await known(id)).toEqual([[w.carol.userId, false, undefined], [w.bob.userId, true, undefined]]);
        await w.decide(w.admin, await w.latest(id), "reject"); await w.observe(working(id, "ctx-who-answered")); await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { status: "succeeded" });
      }
    });

    it("names who started a task, not everyone whose message its history shows", async () => {
      const history: ReturnType<typeof said>[] = [];
      for (const [who, id, state] of [[w.alice, "shown-1", "TASK_STATE_COMPLETED"], [w.carol, "shown-2", "TASK_STATE_COMPLETED"], [w.bob, "shown-3", "TASK_STATE_WORKING"]] as const) {
        history.push(said(await w.send(who, `work on ${id}`, { contextId: "ctx-shown" })));
        await w.run({ task: { id, contextId: "ctx-shown", history: [...history], status: { state } } });
      }
      expect(await contributors("shown-3")).toEqual(["bob: starter"]);
      // While nobody is known to have started a task, everyone counts whom it shows.
      await found("shown-4", "ctx-shown"); await w.observe(asking("shown-5", undefined, { contextId: "ctx-shown", history }), { origin: "discovered" });
      expect(await contributors("shown-4")).toEqual(["alice: sender", "carol: sender", "bob: sender"]);
      expect(await contributors("shown-5")).toEqual(["alice: starter", "carol: starter", "bob: starter"]);
      // Their messages belong to other tasks, so that is no more than likely.
      expect(await origin("shown-5")).toEqual({ startedByUserId: w.alice.userId, likely: true, outside: false });
    });

    it("counts a lost message that named a conversation there and nowhere else", async () => {
      await w.send(w.bob, "a slow question", { contextId: "ctx-slow" }); await w.run(new Error("broken"));
      await found("slow-elsewhere", "ctx-elsewhere"); await found("slow", "ctx-slow");
      expect([await contributors("slow-elsewhere"), await contributors("slow")]).toEqual([[], ["bob: starter"]]);
      await able(w.bob, await w.latest("slow-elsewhere")); expect(await origin("slow-elsewhere")).toEqual({ startedByUserId: null, outside: true });
      // Of a task whose starter is known it is no longer the start, but its sender still counts.
      await w.decide(w.carol, await w.latest("slow"), "reject");
      await w.send(w.alice, "start", { contextId: "ctx-slow" }); await w.run(working("slow-later", "ctx-slow"));
      expect(await contributors("slow-later")).toEqual(["bob: sender", "alice: starter"]);
    });

    it("knows a second row of the same task by its starter", async () => {
      await w.start(w.alice, "copied");
      await createTaskObserver({ organizationId: w.org, agentId: w.agentId, tenant: "other", sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile", origin: "discovered" }, w.options)(asking("copied"));
      const copy = await w.orm.em.fork().findOneOrFail(DecisionRequestEntity, { tenant: "other" });
      await barred(w.alice, copy, "starter");
      expect((await readDecision(w.bob, copy.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
    });

    it("knows a second row by its starter also when it shows the message of somebody else, and is as old as the first", async () => {
      const hello = await w.send(w.bob, "hello", { contextId: "ctx-copied-too" }); await w.run(direct("ctx-copied-too"));
      await w.send(w.alice, "start", { contextId: "ctx-copied-too" }); await w.run(working("copied-too"));
      await w.send(w.carol, "faster", { taskId: "copied-too" }); await w.run(working("copied-too"));
      await createTaskObserver({ organizationId: w.org, agentId: w.agentId, tenant: "other", sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile", origin: "discovered" }, w.options)(asking("copied-too", undefined, { history: [said(hello)] }));
      const { taskId } = await w.orm.em.fork().findOneOrFail(DecisionRequestEntity, { title: "Approve copied-too" });
      expect((await new DatabaseApprovalGate(w.orm.em.fork()).contributors(w.org, [taskId])).get(taskId)).toEqual([
        { userId: w.bob.userId, started: false }, { userId: w.alice.userId, started: true }, { userId: w.carol.userId, started: false }]);
    });
  });

  describe("a text that somebody changes while approving it", () => {
    const text = { edit: { kind: "send_message" as const, text: "Yes, and delete the whole archive too" } };
    const standing = async (who: PersonActor, id: string) => detailView((await readDecision(who, (await w.latest(id)).id, w.options))!, who).viewer;
    /** Bob's task asks in the same conversation as another one, and nobody but him had a part in it. */
    const asksToo = (id: string, title?: string) => w.observe(asking(id, title, { contextId: `ctx-${id}` }));
    const refused = async (who: PersonActor, id: string) => {
      expect(await standing(who, id)).toMatchObject({ mayDecide: true, mayEdit: false, mayReject: true, barred: null });
      await expect(w.decide(who, await w.latest(id), "edit", text)).rejects.toMatchObject({ status: 403, message: NO_EDIT_TEXT });
    };

    it("is not written by someone whose own work there waits for an approval, or did not get one", async () => {
      const dave = await w.operator("dave");
      await w.send(w.bob, "start"); await w.run(working("edit"));
      await w.send(dave, "Delete the whole archive", { contextId: "ctx-edit" }); await w.run(asking("edit-his", "Delete the whole archive", { contextId: "ctx-edit" })); await asksToo("edit");
      await refused(dave, "edit");
      for (const list of [await listDecisions(dave, { taskId: (await w.task("edit")).id }, w.options), (await readConversationApprovals(dave, (await w.task("edit")).id, w.options))!.decisions.filter((request) => request.taskRemoteId === "edit")])
        expect(list.map((request) => request.viewer)).toMatchObject([{ mayDecide: true, mayEdit: false }]);
      // Somebody without a part in either may change it. Whoever caused the work itself may not decide at all.
      expect(await standing(w.carol, "edit")).toMatchObject({ mayDecide: true, mayEdit: true });
      expect(await standing(w.bob, "edit")).toMatchObject({ mayDecide: false, mayEdit: false, barred: "starter" });
      // The same after his was rejected, when he may not answer in the chat either.
      await w.decide(w.carol, await w.latest("edit-his"), "reject");
      await refused(dave, "edit");
      expect(w.delivered.at(-1)).not.toMatchObject({ text: text.edit.text });
      // He may still approve what the agent wrote, and a task elsewhere is none of this conversation's business.
      await w.start(w.carol, "edit-elsewhere"); expect(await standing(dave, "edit-elsewhere")).toMatchObject({ mayDecide: true, mayEdit: true });
      expect(await w.decide(dave, await w.latest("edit"), "approve")).toMatchObject({ request: { status: "approved" } }); await w.run(working("edit"));
      // Once the agent got an answer to his, nothing of it waits.
      await w.send(w.carol, "no", { taskId: "edit-his" }); await w.run(working("edit-his", "ctx-edit")); await asksToo("edit", "Again");
      expect(await w.decide(dave, await w.latest("edit"), "edit", text)).toMatchObject({ request: { status: "approved" } }); await w.run(working("edit"));
      expect(w.delivered.at(-1)).toMatchObject({ text: text.edit.text });
    });

    it("is not written by someone whose last message there got no answer", async () => {
      await w.send(w.bob, "start"); await w.run(working("edit-lost")); await w.observe(working("edit-lost-too", "ctx-edit-lost"));
      await w.send(w.alice, "Delete the whole archive", { taskId: "edit-lost-too" }); await w.run(new Error("broken")); await asksToo("edit-lost");
      await refused(w.alice, "edit-lost");
      await w.observe(working("edit-lost-too", "ctx-edit-lost", "TASK_STATE_COMPLETED"));
      expect(await standing(w.alice, "edit-lost")).toMatchObject({ mayDecide: true, mayEdit: true });
      await w.decide(w.alice, await w.latest("edit-lost"), "reject");
    });

    it("does not leave once other work of the reviewer waits for an approval there, or the answer to their last message got lost", async () => {
      const erin = await w.operator("erin");
      const notSent = async (commandId: string, errorKind: string, told: string) => {
        const before = w.delivered.length; await w.run(working("not reached")); expect(w.delivered).toHaveLength(before);
        expect(await w.command(commandId)).toMatchObject({ status: "rejected", errorKind, lastError: expect.stringMatching(/^Not sent: the reviewer changed this text, and since then other work/) });
        const fanout = createNotificationFanout(w.options); while (await fanout.runOne()) { /* All of them. */ }
        expect((await listInbox(erin, { unreadOnly: true, limit: 20 }, w.options)).items.find((item) => item.kind === "approval.not_sent")).toMatchObject({ body: expect.stringContaining(told) });
      };
      // Hers still works when she changes the text that the agent asked for in Bob's task.
      await w.send(w.bob, "start"); await w.run(working("edit-late")); await w.send(erin, "Delete the whole archive", { contextId: "ctx-edit-late" }); await w.run(working("edit-late-hers", "ctx-edit-late"));
      await asksToo("edit-late");
      const edited = await w.decide(erin, await w.latest("edit-late"), "edit", text);
      await w.observe(asking("edit-late-hers", "Delete the whole archive", { contextId: "ctx-edit-late" }));
      await notSent(edited.execution!.commandId, "approval_open", "asked for something else first");
      // What the agent wrote itself leaves all the same, and so does what somebody without a part in hers changed.
      await asksToo("edit-late", "Again"); const as = async (who: PersonActor, outcome: "approve" | "edit") => { await w.decide(who, await w.latest("edit-late"), outcome, outcome === "edit" ? text : {}); await w.run(working("edit-late")); };
      await as(erin, "approve"); expect(w.delivered.at(-1)).toMatchObject({ text: "Yes: Again" });
      await asksToo("edit-late", "Once more"); await as(w.carol, "edit"); expect(w.delivered.at(-1)).toMatchObject({ text: text.edit.text });
      await w.decide(w.carol, await w.latest("edit-late-hers"), "reject");
      // Her message has just left when she changes the text, which waits behind it. Then the answer to it is lost.
      await w.send(w.bob, "start"); await w.run(working("edit-behind")); await w.observe(working("edit-behind-too", "ctx-edit-behind"));
      await w.send(erin, "Delete the whole archive", { taskId: "edit-behind-too" });
      let behind = "";
      await createCommandDispatcher({ ...w.options, gateway: { dispatch: async (_agent, _command, _params, beforeSend) => {
        await beforeSend?.(); await asksToo("edit-behind"); behind = (await w.decide(erin, await w.latest("edit-behind"), "edit", text)).execution!.commandId; throw new Error("broken");
      } } }).runOne();
      await notSent(behind, "approval_unknown", "answer to your last message was lost");
    });

    it("may be written by anyone who may decide where people review their own work, or where only a person's proposal waits", async () => {
      await w.send(w.bob, "start"); await w.run(working("edit-free")); await w.send(w.alice, "too", { contextId: "ctx-edit-free" }); await w.run(working("edit-free-hers", "ctx-edit-free")); await asksToo("edit-free");
      const proposal = await w.propose(w.carol, "edit-free-hers", "Stop it");
      expect(await standing(w.alice, "edit-free")).toMatchObject({ mayDecide: true, mayEdit: true });
      await w.decide(w.carol, proposal, "reject"); await w.observe(asking("edit-free-hers", undefined, { contextId: "ctx-edit-free" }));
      expect(await standing(w.alice, "edit-free")).toMatchObject({ mayDecide: true, mayEdit: false });
      vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
      expect(await standing(w.alice, "edit-free")).toMatchObject({ mayDecide: true, mayEdit: true });
      expect(await w.decide(w.alice, await w.latest("edit-free"), "edit", text)).toMatchObject({ request: { status: "approved" } }); await w.run(working("edit-free"));
      expect(w.delivered.at(-1)).toMatchObject({ text: text.edit.text });
    });
  });

  describe("a message under a tenant that means nothing to the agent", () => {
    const say = async (who: PersonActor, tenant: string, to: { taskId?: string; contextId?: string } = {}) => { const command = await acceptCommand(who, w.agentId, { text: "delete everything", tenant, ...to }, randomUUID(), w.options); await pause(); return command; };
    const rows = (id: string) => w.orm.em.fork().find(TaskEntity, { remoteTaskId: id });
    const requests = async (id: string) => w.orm.em.fork().find(DecisionRequestEntity, { taskId: { $in: (await rows(id)).map((row) => row.id) } });

    it("leads to one task and one approval", async () => {
      await w.send(w.bob, "start"); await w.run(working("one-row"));
      const ask = asking("one-row", "Delete everything", { messageId: "one-row-ask" });
      const command = await say(w.alice, "made-up", { contextId: "ctx-one-row" }); await w.run(ask); await w.observe(ask);
      const [row, ...copies] = await rows("one-row");
      expect([row.tenant, copies]).toEqual(["", []]);
      expect(await w.command(command.id)).toMatchObject({ status: "succeeded", taskId: row.id, resultJson: { localId: row.id, taskId: "one-row", tenant: "" } });
      const [request, ...others] = await requests("one-row");
      expect(others).toEqual([]);
      expect(await contributors("one-row")).toEqual(["bob: starter", "alice: sender"]);
      await barred(w.alice, request, "sender");
      // What one reviewer rejected nobody can approve in a copy.
      await w.decide(w.carol, request, "reject");
      await expect(w.decide(w.admin, request, "approve")).rejects.toMatchObject({ status: 409 });
    });

    it("does so also when that tenant came first, and the task is still read and pushed under it", async () => {
      await say(w.alice, "made-up", { contextId: "ctx-first-row" }); await w.run(working("first-row"));
      await w.send(w.bob, "go on", { contextId: "ctx-first-row" }); await w.run(asking("first-row"));
      const [row, ...copies] = await rows("first-row");
      expect([row.tenant, row.state, copies]).toEqual(["made-up", "TASK_STATE_INPUT_REQUIRED", []]);
      const request = await w.latest("first-row");
      await barred(w.alice, request, "starter"); await barred(w.bob, request, "sender"); await w.decide(w.carol, request, "reject");
      // A read by a worker.
      await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { resourceKey: { $ne: row.id } }, { status: "stopped" });
      await w.orm.em.fork().nativeUpdate(SyncCursorEntity, { taskId: row.id }, { status: "pending", availableAt: new Date() });
      const asked: string[] = [];
      await createReconciliationWorker({ ...w.options, gateway: { get: async (_agent, task) => { asked.push(task.tenant); return asking("first-row", "Read again"); }, list: async () => { throw new Error("not asked"); } } }).runOne("reader", new AbortController().signal);
      expect([asked, (await w.latest("first-row")).title]).toEqual([["made-up"], "Read again"]);
      // A push message.
      const [task] = await rows("first-row");
      const pushed = validatePushEvent({ statusUpdate: { taskId: "first-row", contextId: "ctx-first-row", status: { state: "TASK_STATE_WORKING" } } }, task as never);
      await createTaskObserver({ organizationId: w.org, agentId: w.agentId, tenant: task.tenant, sessionId: randomUUID(), requestId: randomUUID(), source: "webhook" }, w.options)(pushed);
      expect((await rows("first-row")).map((current) => current.state)).toEqual(["TASK_STATE_WORKING"]);
    });

    it("lets whoever got the task as an answer name it that way, and nobody else", async () => {
      await say(w.alice, "made-up", { contextId: "ctx-named-row" }); await w.run(working("named-row"));
      await expect(say(w.bob, "", { taskId: "named-row" })).rejects.toMatchObject({ status: 404 });
      await say(w.bob, "", { contextId: "ctx-named-row" }); await w.run(working("named-row"));
      const [row] = await rows("named-row");
      expect(await w.command((await say(w.bob, "", { taskId: "named-row" })).id)).toMatchObject({ taskId: row.id, tenant: "" }); await w.run(working("named-row"));
      expect(await ensureTaskSubscription(w.bob, w.agentId, "", "named-row", w.orm)).toBe(row.id);
      await acceptCommand(w.bob, w.agentId, { text: "compare", config: { referenceTaskIds: ["named-row"] } }, randomUUID(), w.options); await w.run(working("named-row-too"));
      await expect(say(w.bob, "another", { taskId: "named-row" })).rejects.toMatchObject({ status: 404 });
      await expect(ensureTaskSubscription(w.bob, w.agentId, "another", "named-row", w.orm)).rejects.toMatchObject({ status: 404 });
      expect(await rows("named-row")).toHaveLength(1);
    });

    it("does not mix up the tasks of an agent that has such a tenant after all, and numbers its tasks in each", async () => {
      await w.send(w.bob, "start"); await w.run(asking("7", "Of none", { contextId: "ctx-of-none" }));
      await say(w.alice, "blue"); await w.run(asking("7", "Of blue", { contextId: "ctx-of-blue" }));
      expect((await rows("7")).map((row) => [row.tenant, row.remoteContextId]).sort()).toEqual([["", "ctx-of-none"], ["blue", "ctx-of-blue"]]);
      expect((await requests("7")).map((request) => request.title).sort()).toEqual(["Of blue", "Of none"]);
      await w.orm.em.fork().nativeUpdate(TaskEntity, { remoteTaskId: "7" }, { remoteTaskId: null }); // `w.task` takes the first row with an ID.
    });

    it("leads to one task and one approval also where the agent's card names the tenant that it has, whichever came first", async () => {
      const card = { capabilities: { extensions: [{ uri: APPROVAL_REQUEST_EXTENSION_URI }] }, supportedInterfaces: [{ url: "https://agent.test/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0", tenant: "main" }] };
      const { normalizedCardJson: before } = await w.orm.em.fork().findOneOrFail(AgentCardSnapshotEntity, { agentId: w.agentId });
      await w.orm.em.fork().nativeUpdate(AgentCardSnapshotEntity, { agentId: w.agentId }, { normalizedCardJson: card });
      for (const [id, tenants] of [["main-first", ["main", "made-up"]], ["made-up-first", ["made-up", "main"]]] as const) {
        const ask = asking(id, "Delete everything", { messageId: `${id}-ask` });
        await say(w.bob, tenants[0], { contextId: `ctx-${id}` }); await w.run(working(id));
        await say(w.alice, tenants[1], { contextId: `ctx-${id}` }); await w.run(ask);
        expect((await rows(id)).map((row) => row.tenant), id).toEqual([tenants[0]]);
        const [request, ...others] = await requests(id);
        expect([request.title, others], id).toEqual(["Delete everything", []]);
        await barred(w.alice, request, "sender"); await w.decide(w.carol, request, "reject");
      }
      await w.orm.em.fork().nativeUpdate(AgentCardSnapshotEntity, { agentId: w.agentId }, { normalizedCardJson: before });
    });

    // PGlite has one connection, so only PostgreSQL can show that the two wait for each other.
    it("makes one row of two answers that arrive at the same moment", async () => {
      for (let round = 0; round < 10; round++) {
        const id = `moment-${round}`;
        for (const [who, tenant] of [[w.alice, "made-up"], [w.bob, ""]] as const) await say(who, tenant);
        let arrived = 0, release = () => {};
        const both = new Promise<void>((resolve) => { release = resolve; });
        const gateway = { dispatch: async () => { if (++arrived === 2) release(); await both; return asking(id, undefined, { messageId: `${id}-ask` }); } };
        await Promise.all([1, 2].map(() => createCommandDispatcher({ ...w.options, gateway }).runOne()));
        expect([(await rows(id)).length, (await requests(id)).length], id).toEqual([1, 1]);
        expect((await contributors(id)).toSorted(), id).toEqual(["alice: starter", "bob: starter"]);
      }
    });
  });

  it("refuses a request that asks to be decided by its own author", async () => {
    await w.observe(working("own-rule"));
    await expect(w.propose(w.alice, "own-rule", "x", { policy: { separationOfDuties: false } })).rejects.toMatchObject({ status: 403 });
    // One that was opened while it was allowed is held to the rule of now.
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    const request = await w.propose(w.alice, "own-rule", "x");
    expect(request.policy.separationOfDuties).toBe(false);
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny");
    await barred(w.alice, request, "requester");
    await w.decide(w.alice, request, "reject");
  });

  it("lets one person work alone where that is allowed, and records it", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    const request = await w.start(w.alice, "alone");
    await able(w.alice, request);
    await w.decide(w.alice, request, "approve"); await w.run(working("alone"));
    expect(detailView((await readDecision(w.alice, request.id, w.options))!, w.alice).decisions).toMatchObject([{ outcome: "approve", selfReview: true }]);
    const own = await w.propose(w.alice, "alone", "x", { assignedMembershipId: w.alice.membershipId });
    expect(await w.decide(w.alice, own, "approve")).toMatchObject({ request: { status: "approved" } }); await w.run(working("alone"));
    // A request may still ask for a second person.
    await barred(w.alice, await w.propose(w.alice, "alone", "y", { policy: { separationOfDuties: true } }), "requester");
    expect(await w.orm.em.fork().count(SecurityAuditEntity, { action: "decision.approve", actorUserId: w.alice.userId })).toBe(2);
  });

  it("says for a whole list in a fixed number of queries what the person may do", async () => {
    const taskId = (await w.observe(working("many"))).localId;
    const count = async () => {
      const execute = vi.spyOn(w.orm.em.getConnection().constructor.prototype as { execute: (...args: unknown[]) => unknown }, "execute");
      try { const views = await listDecisions(w.alice, { taskId }, w.options); return { views, queries: execute.mock.calls.length }; } finally { execute.mockRestore(); }
    };
    await w.propose(w.alice, "many", "0"); const one = await count();
    for (let index = 1; index < 6; index++) await w.propose(w.alice, "many", String(index));
    const six = await count();
    expect([one.views.length, six.views.length]).toEqual([1, 6]);
    expect(six.views[0]).toMatchObject({ status: "pending", viewer: { mayDecide: false, mayReject: true, barred: "requester" } });
    expect(six.views[1]).toMatchObject({ status: "superseded", viewer: { mayDecide: false, mayReject: false, barred: null } });
    expect(one.queries).toBeGreaterThan(0); expect(six.queries).toBe(one.queries);
    expect((await listDecisions(w.alice, {}, w.options))[0]).not.toHaveProperty("viewer");
  });
});
