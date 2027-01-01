import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BAR_TEXT } from "../../../shared/bar-text";
import type { BarReason } from "../../../shared/decision-types";
import type { PersonActor } from "../../application/ports/actor";
import { RemoteRejection } from "../../application/ports/remote-errors";
import { validatePushEvent } from "../../application/services/receive-push";
import type { JsonValue } from "../../domain/persistence-model";
import { acceptCommand, createCommandDispatcher } from "../../runtime/commands";
import { detailView, listDecisions, listEligibleReviewers, readDecision } from "../../runtime/decisions";
import { createReconciliationWorker } from "../../runtime/reconciliation";
import { ensureTaskSubscription } from "../../runtime/subscriptions";
import { createTaskObserver } from "../../runtime/task-persistence";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, pause, saying, working, type ApprovalWorld } from "./approvals.test.support";
import { DecisionEntity, DecisionRequestEntity, SecurityAuditEntity, SyncCursorEntity, TaskCommandEntity, TaskEntity } from "./entities";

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
  const barred = async (who: PersonActor, on: { id: string; currentRevision?: number }, reason: BarReason) => {
    const refusal = { status: 403, message: BAR_TEXT[reason] };
    await expect(w.decide(who, on, "approve")).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "edit", { edit: { kind: "send_message", text: "Something else" } })).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "request_changes")).rejects.toMatchObject(refusal);
    await expect(w.decide(who, on, "delegate", { delegateMembershipId: w.admin.membershipId })).rejects.toMatchObject(refusal);
    expect(detailView((await readDecision(who, on.id, w.options))!, who).viewer).toMatchObject({ mayDecide: false, mayReject: true, barred: reason });
  };
  const able = async (who: PersonActor, on: { id: string }) =>
    expect(detailView((await readDecision(who, on.id, w.options))!, who).viewer).toMatchObject({ mayDecide: true, mayReject: true, barred: null });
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
    await barred(w.alice, request, "starter");
    expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
    // Also when a process of the previous release accepted it, which stored no sender.
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { actorUserId: null });
    expect(await contributors("unconfirmed")).toEqual(["alice: starter"]);
    // What was sent later has nothing to do with it, and neither has a message from days before.
    await w.send(w.carol, "other"); await w.run(new Error("The connection broke."));
    expect(await contributors("unconfirmed")).toEqual(["alice: starter"]);
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { createdAt: new Date(Date.now() - 25 * 3_600_000) });
    expect(await contributors("unconfirmed")).toEqual([]);
  });

  it("counts the sender of a first message that is still on its way as the starter of a task found meanwhile", async () => {
    await w.send(w.alice, "purge");
    let during: Promise<void> | undefined; // Awaited below too: what fails while a message is being sent only ends that message.
    await w.run(asking("early"), () => during = (async () => {
      await w.observe(asking("early"), { origin: "discovered" });
      const request = await w.latest("early");
      await barred(w.alice, request, "starter"); await able(w.bob, request);
      expect((await readDecision(w.bob, request.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
    })());
    await during;
    expect(await contributors("early")).toEqual(["alice: starter"]);
  });

  it("ignores an unconfirmed message when the starter is known", async () => {
    await w.send(w.carol, "something"); await w.run(new Error("The connection broke."));
    const message = await w.send(w.alice, "purge"); await w.run(saying("On it"));
    await w.observe(asking("known", undefined, { history: [{ messageId: message.messageId, role: "ROLE_USER", parts: [{ text: "purge" }] }] }), { origin: "discovered" });
    expect(await contributors("known")).toEqual(["alice: starter"]);
    await w.orm.em.fork().nativeUpdate(TaskCommandEntity, { status: "uncertain" }, { createdAt: new Date(Date.now() - 25 * 3_600_000) });
  });

  describe("in the whole conversation", () => {
    /** The agent asks in a task that Taskbay finds by itself, and its history says nothing about who wrote. */
    const found = (id: string, contextId: string) => w.observe(asking(id, undefined, { contextId }), { origin: "discovered" });
    const direct = (contextId?: string): JsonValue => ({ message: { messageId: randomUUID(), role: "ROLE_AGENT", ...(contextId ? { contextId } : {}), parts: [{ text: "On it" }] } });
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

    it("leaves out who wrote before a task whose starter is known, and who named another task", async () => {
      await w.send(w.carol, "hello", { contextId: "ctx-apart" }); await w.run(direct("ctx-apart"));
      await w.send(w.bob, "start", { contextId: "ctx-apart" }); await w.run(working("apart"));
      await w.send(w.bob, "another", { contextId: "ctx-apart" }); await w.run(working("apart-too", "ctx-apart"));
      await w.send(w.alice, "delete everything", { taskId: "apart-too" }); await w.run(working("apart-too", "ctx-apart"));
      expect(await contributors("apart")).toEqual(["bob: starter"]);
    });

    it("knows a second row of the same task by its starter", async () => {
      await w.start(w.alice, "copied");
      await createTaskObserver({ organizationId: w.org, agentId: w.agentId, tenant: "other", sessionId: randomUUID(), requestId: randomUUID(), source: "reconcile", origin: "discovered" }, w.options)(asking("copied"));
      const copy = await w.orm.em.fork().findOneOrFail(DecisionRequestEntity, { tenant: "other" });
      await barred(w.alice, copy, "starter");
      expect((await readDecision(w.bob, copy.id, w.options))!.origin).toEqual({ startedByUserId: w.alice.userId, outside: false });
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
