import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import { readConversationApprovals } from "../../runtime/decisions";
import { readInbox } from "../../runtime/inbox";
import { listInbox } from "../../runtime/notifications";
import { createNotificationFanout } from "../../runtime/notification-delivery";
import { withTaskQueries } from "../../runtime/task-persistence";
import { createWorkflowService } from "../../runtime/workflow";
import { DatabaseApprovalGate } from "./approval-gate-repository";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";
import { DecisionRequestEntity, TaskEntity } from "./entities";

onEachDatabase("what Home and the notifications say about work that waits", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const home = (who: PersonActor, request: Parameters<typeof readInbox>[1] = {}) => readInbox(who, { limit: 100, ...request }, { orm: w.orm });
  const people = () => [w.admin, w.alice, w.bob, w.carol];
  /** Why each person may not decide this request, as their Home says. */
  const barred = async (id: string) => Object.fromEntries(await Promise.all(people().map(async (who) => [who.displayName, (await home(who)).items.find((item) => item.id === id)?.barred])));

  it("says why the signed-in person may not decide an approval, for every reason", async () => {
    // Alice starts the work, Bob adds to it, Carol opens the request.
    await w.send(w.alice, "start"); await w.run(working("reasons")); await w.send(w.bob, "more", { taskId: "reasons" }); await w.run(working("reasons"));
    const proposal = await w.propose(w.carol, "reasons", "Go on");
    expect(await barred(proposal.id)).toEqual({ admin: null, alice: "starter", bob: "sender", carol: "requester" });
    // Someone else writes a new version of what the agent asked for.
    const asked = await w.start(w.alice, "revised");
    await w.service().revise({ principal: w.bob, requestId: asked.id, expectedRevision: 1, action: { kind: "send_message", text: "Less" } });
    expect(await barred(asked.id)).toEqual({ admin: null, alice: "starter", bob: "author", carol: null });
    // A closed one asks nobody for anything.
    await w.decide(w.carol, { id: asked.id, currentRevision: 2 }, "reject");
    expect(await barred(asked.id)).toEqual({ admin: null, alice: null, bob: null, carol: null });
    // Neither does one that ran out, even before a worker closes it.
    const late = await w.start(w.alice, "too-late");
    expect(await barred(late.id)).toMatchObject({ alice: "starter" });
    await w.runOut(late.id);
    expect(await barred(late.id)).toEqual({ admin: null, alice: null, bob: null, carol: null });
    // The rows themselves are the same for everyone, so pages keep their size. A task never carries a reason.
    expect((await home(w.alice)).items.map((item) => item.id)).toEqual((await home(w.admin)).items.map((item) => item.id));
    expect((await home(w.alice, { kind: "task" })).items.every((item) => !("barred" in item))).toBe(true);
  });

  it("bars nobody where people may review their own work, except by the request's own policy", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    const asked = await w.start(w.alice, "alone");
    expect(await barred(asked.id)).toEqual({ admin: null, alice: null, bob: null, carol: null });
    await w.decide(w.alice, asked, "reject");
    const proposal = await w.propose(w.alice, "alone", "Go on", { policy: { separationOfDuties: true } });
    expect(await barred(proposal.id)).toMatchObject({ alice: "requester", bob: null });
    await w.decide(w.alice, proposal, "reject");
  });

  it("counts what a person can settle, and says why not for the rest, exactly as the server would refuse their answer", async () => {
    const reader = await w.person("reader"); await w.grant(reader, null, "read"); const viewer = await w.person("viewer", "viewer"); await w.grant(viewer);
    const everyone = [...people(), reader, viewer];
    const waiting = (id: string, contextId?: string, state = "TASK_STATE_INPUT_REQUIRED") => working(id, contextId, state);
    /** What each person's Home says about an item: "you", or why not. `kind: "task"` also lists a task whose own approval is open. */
    const says = async (id: string, request: Parameters<typeof home>[1] = {}) => Object.fromEntries(await Promise.all(everyone.map(async (who) => {
      const item = (await home(who, { view: "needs-input", ...request })).items.find((candidate) => candidate.id === id);
      return [who.displayName, item && (item.needsYou ? "you" : item.blocked)];
    })));
    const reads = { reader: "read_only", viewer: "read_only" };

    // A plain question: everyone who may operate the agent can answer.
    await w.send(w.alice, "start"); await w.run(waiting("plain-question"));
    await w.send(w.alice, "start"); await w.run(waiting("plain-access", undefined, "TASK_STATE_AUTH_REQUIRED"));
    for (const id of ["plain-question", "plain-access"]) expect(await says((await w.task(id)).id)).toEqual({ admin: "you", alice: "you", bob: "you", carol: "you", ...reads });

    // An open approval is decided by someone who had no part. The task itself waits for that decision, and so does one beside it.
    const request = await w.start(w.alice, "gated", "ctx-gated"); await w.observe(waiting("beside", "ctx-gated"));
    expect(await says(request.id)).toEqual({ admin: "you", alice: "barred", bob: "you", carol: "you", ...reads });
    for (const id of ["gated", "beside"]) expect(await says((await w.task(id)).id, { kind: "task" })).toEqual({ admin: "approval_open", alice: "approval_open", bob: "approval_open", carol: "approval_open", ...reads });
    // After a rejection the person who caused the work is still kept from answering, in the whole conversation.
    await w.decide(w.carol, request, "reject");
    for (const id of ["gated", "beside"]) expect(await says((await w.task(id)).id)).toEqual({ admin: "you", alice: "approval_unanswered", bob: "you", carol: "you", ...reads });

    // Assigned to one person: only they and administrators decide.
    const assigned = await w.start(w.alice, "handed-on");
    await w.decide(w.bob, assigned, "delegate", { delegateMembershipId: w.carol.membershipId });
    expect(await says(assigned.id)).toEqual({ admin: "you", alice: "barred", bob: "assigned", carol: "you", ...reads });
    // Sent back, it waits for a new version, which everyone who may operate the agent may write. Whoever caused the work knows best what to say.
    const sentBack = await w.start(w.alice, "sent-back"); await w.decide(w.bob, sentBack, "request_changes");
    expect(await says(sentBack.id)).toEqual({ admin: "you", alice: "you", bob: "you", carol: "you", ...reads });
    await w.service().revise({ principal: w.alice, requestId: sentBack.id, action: { kind: "send_message", text: "Only the old ones" }, expectedRevision: 1 });
    expect(await says(sentBack.id)).toEqual({ admin: "you", alice: "barred", bob: "you", carol: "you", ...reads });
    // One that ran out waits for nobody.
    const late = await w.start(w.alice, "over"); await w.runOut(late.id);
    expect(await says(late.id)).toEqual({ admin: undefined, alice: undefined, bob: undefined, carol: undefined, reader: undefined, viewer: undefined });

    // One conversation, however its ID is spelled.
    await w.observe(asking("spelled", undefined, { contextId: "CTX-Spelled" })); await w.observe(waiting("spelled-beside", "{ctx-spelled}"));
    expect(await says((await w.task("spelled-beside")).id)).toEqual({ admin: "approval_open", alice: "approval_open", bob: "approval_open", carol: "approval_open", ...reads });
    // An answer that was lost may have been a question, so its sender waits until somebody knows.
    await w.observe(waiting("answer-lost")); await w.send(w.alice, "go on", { contextId: "ctx-answer-lost" }); await w.run(new Error("broken"));
    expect(await says((await w.task("answer-lost")).id)).toEqual({ admin: "you", alice: "approval_unknown", bob: "you", carol: "you", ...reads });

    // The same answer as trying to send, for every waiting task and everyone who may operate the agent.
    let compared = 0;
    for (const who of people()) for (const item of (await home(who, { kind: "task", view: "needs-input" })).items) {
      const { block } = (await readConversationApprovals(who, item.id, w.options))!;
      expect([who.displayName, item.title, item.blocked]).toEqual([who.displayName, item.title, block?.kind]); compared++;
    }
    expect(compared).toBeGreaterThan(20);
    // Where people may review their own work, nobody is kept from answering.
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    expect(await says((await w.task("gated")).id)).toMatchObject({ alice: "you", bob: "you", ...reads });
  });

  it("works that out once for a page, however many approvals and waiting tasks it has", async () => {
    for (let index = 0; index < 12; index++) await w.decide(w.carol, await w.start(w.alice, `waiting-${index}`), "reject");
    for (let index = 0; index < 12; index++) await w.start(w.alice, `many-${index}`);
    const contributors = vi.spyOn(DatabaseApprovalGate.prototype, "contributors");
    const execute = vi.spyOn(Object.getPrototypeOf(w.orm.em.getConnection()) as { execute: (...args: unknown[]) => unknown }, "execute");
    try {
      const statements = async (limit: number, request: object) => { contributors.mockClear(); execute.mockClear(); const { items } = await home(w.bob, { ...request, limit }); return [items.length, contributors.mock.calls.length, execute.mock.calls.length]; };
      for (const request of [{ kind: "approval", status: "pending" }, { kind: "task", status: "TASK_STATE_INPUT_REQUIRED" }, { view: "needs-input" }]) {
        const [two, twelve] = [await statements(2, request), await statements(12, request)];
        expect([two[0], two[1]]).toEqual([2, 1]);
        expect(twelve).toEqual([12, 1, two[2]]);
      }
      // Nothing on the page waits for a person, nothing asked.
      contributors.mockClear(); await home(w.bob, { kind: "task", view: "done" }); expect(contributors).not.toHaveBeenCalled();
    } finally { contributors.mockRestore(); execute.mockRestore(); }
  });

  it("names a task without a title by the start of the agent's own ID", async () => {
    await w.observe(working("7f3a9c21-5b1e")); await w.send(w.alice, "Sweep the logs"); await w.run(working("titled"));
    const titles = Object.fromEntries((await home(w.admin, { kind: "task" })).items.map((item) => [item.id, item.title]));
    expect(titles[(await w.task("7f3a9c21-5b1e")).id]).toBe("Task 7f3a9c21");
    expect(titles[(await w.task("titled")).id]).toBe("Sweep the logs");
  });

  it("says when what a notification asked for is done", async () => {
    const told = async (who: PersonActor, kind: string, taskId: string) => {
      const fanout = createNotificationFanout({ orm: w.orm }); while (await fanout.runOne());
      return (await listInbox(who, { unreadOnly: false, limit: 100 }, { orm: w.orm })).items.filter((item) => item.kind === kind && item.taskId === taskId).map((item) => item.resolved);
    };
    const request = await w.start(w.alice, "notified");
    expect(await told(w.bob, "approval.requested", request.taskId)).toEqual([false]);
    // Sent back is not closed: the request waits for a new version.
    await w.decide(w.carol, request, "request_changes");
    expect(await told(w.bob, "approval.requested", request.taskId)).toEqual([false]);
    await w.service().revise({ principal: w.carol, requestId: request.id, expectedRevision: 1, action: { kind: "send_message", text: "Less" } });
    await w.decide(w.bob, { id: request.id, currentRevision: 2 }, "approve"); await w.run(working("notified"));
    expect(await told(w.bob, "approval.requested", request.taskId)).toEqual([true]);
    // One that ran out is over, even before a worker closes it.
    const late = await w.start(w.alice, "ran-out");
    expect(await told(w.bob, "approval.requested", late.taskId)).toEqual([false]);
    await w.runOut(late.id);
    expect((await w.orm.em.fork().findOneOrFail(DecisionRequestEntity, { id: late.id })).status).toBe("pending");
    expect(await told(w.bob, "approval.requested", late.taskId)).toEqual([true]);

    // A plain question is done when the agent goes on, owned work when it is finished.
    await w.send(w.alice, "start"); await w.run(working("question", undefined, "TASK_STATE_INPUT_REQUIRED")); const { id } = await w.task("question");
    await createWorkflowService({ orm: w.orm }).assign(w.admin, id, w.bob.membershipId);
    expect([await told(w.bob, "task.needs_input", id), await told(w.bob, "task.assigned", id)]).toEqual([[false], [false]]);
    await w.orm.em.fork().nativeUpdate(TaskEntity, { id }, { state: "TASK_STATE_WORKING" });
    expect([await told(w.bob, "task.needs_input", id), await told(w.bob, "task.assigned", id)]).toEqual([[true], [false]]);
    // Handed on, it is no longer Bob's to do.
    await createWorkflowService({ orm: w.orm }).assign(w.admin, id, w.carol.membershipId);
    expect([await told(w.bob, "task.assigned", id), await told(w.carol, "task.assigned", id)]).toEqual([[true], [false]]);
    await w.observe(working("question", undefined, "TASK_STATE_COMPLETED"));
    expect(await told(w.carol, "task.assigned", id)).toEqual([true]);
  });

  it("reports a message that Taskbay held back as refused, with the reason and the text", async () => {
    await w.send(w.alice, "start"); await w.run(working("steered")); const { id } = await w.task("steered");
    const held = await w.send(w.bob, "Stop at staging", { taskId: "steered" }, randomUUID());
    await w.observe(asking("steered")); await w.run(working("never"));
    const detail = await withTaskQueries(w.admin, (queries, organizationId) => queries.detail(organizationId, id), w.orm, w.store);
    expect(detail?.steering).toMatchObject([{ messageId: held.messageId, outcome: "refused", errorKind: "approval_open", text: "Stop at staging" }]);
  });
});
