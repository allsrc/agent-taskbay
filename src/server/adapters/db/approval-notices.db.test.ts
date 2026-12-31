import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PersonActor } from "../../application/ports/actor";
import type { NotificationEvent } from "../../domain/notification-model";
import { enqueueNotificationEvent } from "../../application/services/notification-fanout";
import { createNotificationFanout } from "../../runtime/notification-delivery";
import { listInbox } from "../../runtime/notifications";
import { onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";
import { createPersistenceRepositories } from "./repositories";

const NOBODY = "No one else can review this. Add a reviewer, reject it, or cancel the task.";

onEachDatabase("who hears about an approval", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(async () => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); for (const who of [w.alice, w.bob, w.carol]) await w.enabled(who, true); });

  const notices = async (requestId: string, kind: NotificationEvent["kind"]) => {
    const fanout = createNotificationFanout({ orm: w.orm });
    while (await fanout.runOne()) { /* Everything that happened so far. */ }
    const told: Record<string, string> = {};
    for (const who of [w.admin, w.alice, w.bob, w.carol]) {
      const { items } = await listInbox(who, { unreadOnly: false, limit: 50 }, { orm: w.orm }).catch(() => ({ items: [] }));
      const found = items.find((item) => item.link === `/approvals/${requestId}` && item.kind === kind);
      if (found) told[who.displayName] = `${found.title}: ${found.body}`;
    }
    return told;
  };
  const people = async (requestId: string, kind: NotificationEvent["kind"]) => Object.keys(await notices(requestId, kind));
  const expiring = (request: { id: string; taskId: string }) => w.orm.em.fork().transactional((tx) =>
    enqueueNotificationEvent(createPersistenceRepositories(tx).outbox, w.org, { kind: "approval.expiring", taskId: request.taskId, subjectId: request.id }, new Date()));
  const revise = (who: PersonActor, requestId: string, expectedRevision = 1) =>
    w.service().revise({ principal: who, requestId, expectedRevision, action: { kind: "send_message", text: `Version ${expectedRevision + 1}` } });

  it("tells the people who may decide, not the ones who had a part in the work", async () => {
    const request = await w.start(w.alice, "usual");
    expect(await notices(request.id, "approval.requested")).toEqual(Object.fromEntries(["admin", "bob", "carol"].map((name) => [name, "Approval needed: “Approve usual” from Agent (high risk)"])));
    await revise(w.bob, request.id);
    expect(await people(request.id, "approval.revised")).toEqual(["admin", "carol"]);
    await expiring(request);
    expect(await people(request.id, "approval.expiring")).toEqual(["admin", "carol"]);
  });

  it("tells the administrators when nobody is left who may decide", async () => {
    for (const who of [w.alice, w.bob, w.carol]) await w.enabled(who, false);
    const request = await w.start(w.admin, "nobody");
    expect(await notices(request.id, "approval.requested")).toEqual({ admin: `Approval needs another reviewer: “Approve nobody” from Agent (high risk). ${NOBODY}` });
    await expiring(request);
    expect((await notices(request.id, "approval.expiring")).admin).toContain(NOBODY);
  });

  it("tells an administrator when the person it is assigned to may no longer decide", async () => {
    await w.observe(working("assigned"));
    const request = await w.propose(w.alice, "assigned", "x", { assignedMembershipId: w.bob.membershipId });
    expect(await people(request.id, "approval.requested")).toEqual(["bob"]);
    await revise(w.bob, request.id);
    expect(await people(request.id, "approval.revised")).toEqual(["admin"]);
  });

  it("tells the person who works alone about their own work where that is allowed", async () => {
    vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "allow");
    for (const who of [w.alice, w.bob, w.carol]) await w.enabled(who, false);
    const request = await w.start(w.admin, "alone");
    expect(await notices(request.id, "approval.requested")).toEqual({ admin: "Approval needed: “Approve alone” from Agent (high risk)" });
    // They know about a request they opened themselves.
    await w.decide(w.admin, request, "reject");
    expect(await notices((await w.propose(w.admin, "alone", "x")).id, "approval.requested")).toEqual({});
  });
});
