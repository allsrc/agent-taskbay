import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import { detailView, listDecisions, listEligibleReviewers, readConversationApprovals, readDecision } from "../../runtime/decisions";
import { whyNotYou } from "../../../lib/approvals";
import { onEachDatabase, saying, working, type ApprovalWorld } from "./approvals.test.support";

const HELPS = "start a new conversation, or have an administrator give somebody else access to the agent.";

onEachDatabase("when nobody is left who may approve", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  /** These people get a direct answer in the conversation. Then Alice asks for work, and the agent asks for an approval. */
  const after = async (id: string, people: PersonActor[], contextId = `ctx-${id}`) => {
    for (const who of people) { await w.send(who, "hello", { contextId }); await w.run(saying("Hello")); }
    return w.start(w.alice, id, contextId);
  };
  const standing = async (who: PersonActor, on: { id: string }) => detailView((await readDecision(who, on.id, w.options))!, who).viewer;
  const inConversation = async (who: PersonActor, on: { taskId: string }) => (await readConversationApprovals(who, on.taskId, w.options))!;

  it("tells everyone who looks at the approval, also someone who may only read, until somebody else gets access", async () => {
    const reader = await w.person("reader"); await w.grant(reader, null, "read");
    const request = await after("everyone", [w.admin, w.bob, w.carol]);
    for (const who of [w.alice, w.admin, w.bob, w.carol, reader]) {
      expect(await standing(who, request), who.displayName).toMatchObject({ mayDecide: false, nobodyLeft: true });
      expect((await inConversation(who, request)).decisions, who.displayName).toMatchObject([{ viewer: { nobodyLeft: true } }]);
    }
    expect(await listDecisions(w.alice, { taskId: request.taskId }, w.options)).toMatchObject([{ viewer: { nobodyLeft: true } }]);
    const dora = await w.operator("dora");
    for (const who of [w.alice, reader, dora]) expect(await standing(who, request), who.displayName).not.toHaveProperty("nobodyLeft");
    expect(await standing(dora, request)).toMatchObject({ mayDecide: true });
    await w.enabled(dora, false);
  });

  it("tells whoever may not answer the agent that nobody else can either, in the refusal and before they try", async () => {
    const request = await after("unanswered", [w.admin, w.bob, w.carol]);
    await w.decide(w.bob, request, "reject");
    const says = async () => ({ refused: await w.send(w.alice, "yes", { taskId: "unanswered" }).then(() => undefined, (error: { message: string; kind: string; details: { requests: unknown[] } }) => error), block: (await inConversation(w.alice, request)).block });
    const stuck = await says();
    expect(stuck.refused).toMatchObject({ kind: "approval_unanswered", message: `The agent asked for an approval, and Taskbay does not know that it got one. You had a part in this work, and nobody is left who may answer. Cancel the task and ${HELPS}` });
    expect(stuck.refused!.details).toEqual(stuck.block);
    expect(stuck.block).toMatchObject({ kind: "approval_unanswered", requests: [{ id: request.id, nobodyLeft: true }] });
    const erin = await w.operator("erin");
    const free = await says();
    expect(free.refused).toMatchObject({ kind: "approval_unanswered", message: "The agent asked for an approval, and Taskbay does not know that it got one. You had a part in this work, so someone else must answer." });
    expect(free.block!.requests[0]).not.toHaveProperty("nobodyLeft");
    // And so she can: a reply that Alice proposes has somebody who may approve it.
    await w.decide(erin, await w.propose(w.alice, "unanswered", "Yes"), "approve"); await w.run(working("unanswered"));
    await w.enabled(erin, false);
  });

  it("does not say so while one person is left, or where people may review their own work", async () => {
    const request = await after("one-left", [w.admin, w.bob]);
    for (const who of [w.alice, w.bob]) expect(await standing(who, request), who.displayName).not.toHaveProperty("nobodyLeft");
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    expect(await standing(w.alice, await after("alone", [w.admin, w.bob, w.carol]))).toMatchObject({ mayDecide: true });
  });

  it("says so when the request is assigned to someone who lost access, and only administrators with a part in the work remain", async () => {
    await w.send(w.admin, "start"); await w.run(working("assigned"));
    const request = await w.propose(w.alice, "assigned", "Yes", { assignedMembershipId: w.bob.membershipId });
    expect(await standing(w.carol, request), "Bob can").not.toHaveProperty("nobodyLeft");
    await w.enabled(w.bob, false);
    expect(await standing(w.carol, request)).toMatchObject({ barred: null, mayDecide: false, mayReject: true, nobodyLeft: true });
    // An administrator without a part in it decides also what is assigned to somebody else.
    await w.enabled(w.bob, true); await w.send(w.alice, "start"); await w.run(working("assigned-too"));
    const other = await w.propose(w.alice, "assigned-too", "Yes", { assignedMembershipId: w.bob.membershipId }); await w.enabled(w.bob, false);
    expect(await standing(w.carol, other)).not.toHaveProperty("nobodyLeft");
    await w.enabled(w.bob, true);
  });

  it("says to whom it is assigned when only that stands in the way, in the same words everywhere, and asking again helps", async () => {
    await w.send(w.admin, "start"); await w.run(working("away"));
    const request = await w.propose(w.alice, "away", "Yes", { assignedMembershipId: w.bob.membershipId });
    await w.enabled(w.bob, false);
    const refusal = (who: PersonActor, on: { id: string }) => w.decide(who, on, "approve").then(() => undefined, (error: { status: number; message: string }) => [error.status, error.message]);
    const ROLES = [[w.alice, "You opened this request, and it is assigned to bob, who can no longer decide it. Withdraw it and request the approval again."],
      [w.admin, "You started this work, and the request is assigned to bob, who can no longer decide it. Reject it and request the approval again."],
      // She is the one who could approve it, so she should not be the one who asks.
      [w.carol, "This request is assigned to bob, who can no longer decide it. Reject it, and let someone who had a part in the work request the approval again."]] as const;
    for (const [who, text] of ROLES) {
      const viewer = await standing(who, request);
      expect(viewer, who.displayName).toMatchObject({ nobodyLeft: true, assignedTo: "bob" });
      expect((await inConversation(who, request)).decisions, who.displayName).toMatchObject([{ viewer: { assignedTo: "bob" } }]);
      expect(await listDecisions(who, { taskId: request.taskId }, w.options), who.displayName).toMatchObject([{ viewer: { assignedTo: "bob" } }]);
      expect([whyNotYou({ ...request, viewer }), await refusal(who, request)], who.displayName).toEqual([text, [403, text]]);
    }
    await w.decide(w.alice, request, "reject");
    const again = await w.propose(w.alice, "away", "Yes");
    expect(await standing(w.carol, again)).toMatchObject({ mayDecide: true });
    await w.decide(w.carol, again, "approve"); await w.run(working("away"));
    await w.enabled(w.bob, true);
  });

  it("does not blame the assignment when nobody else could approve it either, or when somebody still can", async () => {
    await after("no-help", [w.admin, w.bob, w.carol]); await w.decide(w.bob, await w.latest("no-help"), "reject");
    const erik = await w.operator("erik"), request = await w.propose(w.alice, "no-help", "Yes", { assignedMembershipId: erik.membershipId });
    for (const who of [w.carol, w.alice]) expect(await standing(who, request), who.displayName).not.toHaveProperty("assignedTo");
    await w.enabled(erik, false);
    const stuck = await standing(w.carol, request);
    expect(stuck).toMatchObject({ nobodyLeft: true }); expect(stuck).not.toHaveProperty("assignedTo");
    await expect(w.decide(w.carol, request, "approve")).rejects.toMatchObject({ status: 403, message: `You wrote in the conversation that led to this request, and nobody is left who may approve it. Reject it and ${HELPS}` });
  });

  it("does not count the author of a version that was sent back: somebody else may write the next one", async () => {
    await w.enabled(w.admin, false);
    const request = await w.start(w.alice, "sent-back");
    await w.decide(w.carol, request, "request_changes");
    const { request: second } = await w.service().revise({ principal: w.bob, requestId: request.id, action: { kind: "send_message", text: "Only staging" }, expectedRevision: 1 });
    await w.decide(w.carol, second, "request_changes");
    await w.send(w.carol, "I will ask around", { taskId: "sent-back" }); await w.run(saying("Fine"));
    for (const who of [w.alice, w.carol]) expect(await standing(who, request), `${who.displayName}, because Bob can`).not.toHaveProperty("nobodyLeft");
    await w.enabled(w.bob, false);
    expect(await standing(w.alice, request)).toMatchObject({ mayDecide: false, nobodyLeft: true });
    await w.enabled(w.bob, true);
    // Alice writes the next version, and then he may approve it.
    const { request: third } = await w.service().revise({ principal: w.alice, requestId: request.id, action: { kind: "send_message", text: "Staging, after a backup" }, expectedRevision: 2 });
    expect(await standing(w.bob, third)).toMatchObject({ mayDecide: true });
    await w.enabled(w.admin, true);
  });

  it("names for a proposal the people who could approve it, also while a request of one of them is open", async () => {
    await w.observe(working("replaced"));
    await w.propose(w.bob, "replaced", "One");
    const bob = async (forProposal: boolean) => (await listEligibleReviewers(w.alice, (await w.task("replaced")).id, { ...w.options, forProposal }))!.find((person) => person.displayName === "bob")!.barred;
    expect([await bob(false), await bob(true)]).toEqual(["requester", null]);
    const proposal = await w.propose(w.alice, "replaced", "Two", { assignedMembershipId: w.bob.membershipId });
    expect(await standing(w.bob, proposal)).toMatchObject({ mayDecide: true });
  });

  it("looks at the people of each skill by themselves", async () => {
    for (const who of [w.admin, w.bob, w.carol]) { await w.send(who, "hello", { contextId: "ctx-skills" }); await w.run(saying("Hello", "ctx-skills")); }
    const frank = await w.person("frank"); await w.grant(frank, "other");
    const requests = [];
    for (const skillId of ["public", "other"]) { await w.observe(working(`skill-${skillId}`, "ctx-skills"), { skillId }); requests.push(await w.propose(w.alice, `skill-${skillId}`, "Yes")); }
    const { decisions } = await inConversation(w.alice, requests[0]);
    expect(requests.map(({ id }) => decisions.find((decision) => decision.id === id)!.viewer!.nobodyLeft ?? false)).toEqual([true, false]);
    await w.enabled(frank, false);
  });

  it("asks for the people once, however many approvals are open in a conversation", async () => {
    const count = async (taskId: string) => {
      const execute = vi.spyOn(w.orm.em.getConnection().constructor.prototype as { execute: (...args: unknown[]) => unknown }, "execute");
      try { const { decisions } = await inConversation(w.alice, { taskId }); return [decisions.length, execute.mock.calls.length]; } finally { execute.mockRestore(); }
    };
    await w.send(w.bob, "start", { contextId: "ctx-many" }); await w.run(working("many-1", "ctx-many"));
    await w.send(w.bob, "start", { contextId: "ctx-many" }); await w.run(working("many-2", "ctx-many"));
    const first = await w.propose(w.alice, "many-1", "One");
    const [one, queries] = await count(first.taskId);
    await w.propose(w.alice, "many-2", "Two");
    expect([one, ...await count(first.taskId)]).toEqual([1, 2, queries]);
  });
});
