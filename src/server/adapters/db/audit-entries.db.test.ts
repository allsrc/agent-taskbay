import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { personActor, systemActor, type PersonActor } from "../../application/ports/actor";
import type { AuditQuery } from "../../application/ports/audit";
import { auditCsv, auditView, createAuditService, recordCancelRelatedAudit } from "../../runtime/audit";
import { grantService, peopleService } from "../../runtime/access-administration";
import { createWorkflowService } from "../../runtime/workflow";
import { asking, onEachDatabase, working, type ApprovalWorld } from "./approvals.test.support";
import { DatabaseAgentRegistry } from "../../runtime/agent-registry";
import { DatabaseAuditLog } from "./audit-log";
import { AgentEntity, TaskCommandEntity } from "./entities";

onEachDatabase("what an audit entry says", (open) => {
  let w: ApprovalWorld, close: () => Promise<void>;
  beforeAll(async () => { ({ world: w, close } = await open()); }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await close?.(); });
  beforeEach(() => { vi.stubEnv("A2A_APPROVAL_SELF_REVIEW", "deny"); });

  const page = (query: Partial<AuditQuery> = {}, who: PersonActor = w.admin) => createAuditService({ orm: w.orm }).page(who, { limit: 200, ...query });
  const trail = async (remote: string, group?: AuditQuery["group"], who?: PersonActor) => page({ taskId: (await w.task(remote)).id, group }, who);
  /** A fact as the previous release wrote it: nothing but the action and its target. */
  const oldFact = async (action: string, targetId: string, actorUserId: string | null = null) => {
    const id = randomUUID();
    await w.orm.em.getConnection().execute(`insert into security_audit_events (id, organization_id, actor_user_id, actor_type, action, target_id, event_key, created_at)
      values (?, ?, ?, ?, ?, ?, ?, now())`, [id, w.org, actorUserId, actorUserId ? "user" : "system", action, targetId, randomUUID()]);
    return `aud:${id}`;
  };
  const entry = async (key: string) => (await page()).entries.find((candidate) => candidate.key === key);

  it("puts a task's first message in its trail, with who sent it, how, to which agent and what became of it", async () => {
    const command = await w.send(personActor(w.alice, "ag-ui"), "start"); await w.run(working("first"));
    const task = await w.task("first");
    const { entries, agents, people, context } = await trail("first", "commands", w.bob);
    expect(entries).toMatchObject([{ kind: "task.send.accepted", actorUserId: w.alice.userId, taskId: task.id, agentId: w.agentId, surface: "ag-ui", subjectId: command.id,
      data: { commandId: command.id, messageId: command.messageId, delivery: "succeeded", senderUserId: w.alice.userId, actorType: "user" } }]);
    expect(entries[0].data).not.toHaveProperty("decisionId");
    expect(entries[0].data).not.toHaveProperty("errorKind");
    expect(agents).toEqual({ [w.agentId]: { name: "Agent" } });
    expect(people[w.alice.userId]).toBe("alice");
    expect(context[task.id]).toMatchObject({ title: "start", taskId: "first" });
  });

  it("tells an approval's delivery from a message that someone typed", async () => {
    const request = await w.start(w.alice, "approved");
    const { decision } = await w.decide(w.bob, request, "approve"); await w.run(working("approved"));
    const sent = (await trail("approved", "commands")).entries;
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ kind: "task.send.accepted", actorUserId: w.bob.userId, data: { decisionId: decision.id, approvalRequestId: request.id, messageId: `decision-${decision.id}`, delivery: "succeeded" } });
    expect(sent[1].data).not.toHaveProperty("decisionId");
  });

  it("shows a held message among the messages, with its sender, though Taskbay itself held it", async () => {
    await w.send(w.alice, "start"); await w.run(working("held"));
    const late = await w.send(w.carol, "one more thing", { taskId: "held" });
    await w.observe(asking("held")); await w.run(working("never"));
    const { entries, people } = await trail("held", "commands");
    expect(entries[0]).toMatchObject({ kind: "task.send.held", actorUserId: null, agentId: w.agentId, surface: null, subjectId: late.id,
      data: { actorType: "system", reason: "command-dispatch", errorKind: "approval_open", delivery: "rejected", senderUserId: w.carol.userId, commandId: late.id } });
    expect(entries.map((candidate) => candidate.kind)).toEqual(["task.send.held", "task.send.accepted", "task.send.accepted"]);
    // The held one is the only entry that would name nobody else.
    expect((await page({ group: "commands", limit: 1 })).people).toEqual({ [w.carol.userId]: "carol" });
    expect(people[w.carol.userId]).toBe("carol");
    expect((await page({ group: "access" })).entries.map((candidate) => candidate.kind)).not.toContain("task.send.held");
  });

  it("names the agent of approvals, ownership and notes, and why an approval closed", async () => {
    const request = await w.start(w.alice, "owned"); const { id } = await w.task("owned");
    await w.expire(request.id);
    const work = createWorkflowService({ orm: w.orm });
    await work.claim(w.bob, id); await work.addNote(w.bob, id, { body: "Private", noteKey: "n" });
    const { entries } = await trail("owned");
    expect(new Set(entries.map((candidate) => candidate.kind))).toEqual(new Set(["task.send.accepted", "decision.requested", "decision.expired", "task.claimed", "task.note_added"]));
    for (const { kind, agentId, surface } of entries) expect([kind, agentId, surface]).toEqual([kind, w.agentId, kind === "task.send.accepted" ? "web" : null]);
    expect(entries.find((candidate) => candidate.kind === "decision.expired")?.data).toMatchObject({ title: "Approve owned", actorType: "system", reason: "decision-sweep" });
  });

  it("reads what the previous release wrote, under today's names", async () => {
    await w.send(w.alice, "start"); await w.run(working("old"));
    const task = await w.task("old");
    const command = await w.orm.em.fork().findOneOrFail(TaskCommandEntity, { taskId: task.id });
    const counts = { requested: 2, canceled: 1, refused: 1, failed: 0 };
    const facts: Array<[string, string, object]> = [
      ["task.send.accepted", command.id, { kind: "task.send.accepted", taskId: task.id, agentId: w.agentId, data: { commandId: command.id } }],
      ["task.discovery.tracked", task.id, { kind: "task.discovery.tracked", taskId: task.id, agentId: w.agentId }],
      ["task.cancel.related", JSON.stringify({ taskId: task.id, ...counts }), { kind: "task.cancel.related", taskId: task.id, agentId: w.agentId, subjectId: task.id, data: { actorType: "user", ...counts } }],
      ["agent.nickname.set", w.agentId, { kind: "agent.nickname.set", agentId: w.agentId, taskId: null }],
      ["credential.rotated", w.agentId, { kind: "credential.rotated", agentId: w.agentId }],
      ["task.discovery.found", w.agentId, { kind: "task.discovery.found", agentId: w.agentId }],
      ["task.discovery.mode_changed.auto", w.agentId, { kind: "task.discovery.mode_changed", agentId: w.agentId, data: { mode: "auto", actorType: "user" } }],
      ["push.cleanup.3", w.agentId, { kind: "push.cleanup", agentId: w.agentId, data: { removed: "3", actorType: "user" } }],
      ["team.addTeamMember", randomUUID(), { kind: "team.member_added", agentId: null, taskId: null }],
      ["session.started", w.alice.membershipId, { kind: "session.started", agentId: null, taskId: null, data: { actorType: "user" } }],
      ["something.unknown", "not a UUID", { kind: "something.unknown", subjectId: "not a UUID", agentId: null }],
    ];
    for (const [action, target, expected] of facts) expect(await entry(await oldFact(action, target, w.alice.userId)), action).toMatchObject({ surface: null, actorUserId: w.alice.userId, ...expected });
    // The task's own trail finds the three that name the task only through their target or their command.
    expect((await trail("old")).entries.map((candidate) => candidate.kind)).toEqual(["task.cancel.related", "task.discovery.tracked", "task.send.accepted", "task.send.accepted"]);
  });

  it("names the person where only the entry's subject does: provisioning, and the previous release", async () => {
    const erin = await w.person("erin");
    const key = await oldFact("member.deactivated", erin.membershipId, w.admin.userId);
    const { entries, people } = await page({ group: "access", limit: 2 });
    expect(entries[0].key).toBe(key);
    expect(entries.map((candidate) => [candidate.kind, people[candidate.subjectId!]])).toEqual([["member.deactivated", "erin"], ["identity.provisioned", "erin"]]);
  });

  it("gives the same entries page by page as at once, in every group", async () => {
    // More entries of one moment than fit on a page.
    await w.orm.em.getConnection().execute(`insert into security_audit_events (id, organization_id, actor_type, action, target_id, event_key, created_at)
      select gen_random_uuid(), ?, 'system', 'team.created', 'same moment', 'same-moment-' || i, '2026-01-01T00:00:00Z' from generate_series(1, 7) i`, [w.org]);
    const all = (await page()).entries;
    for (const group of ["all", "approvals", "ownership", "commands", "access"] as const) {
      const whole = (await page({ group })).entries;
      const paged: typeof whole = []; let cursor: string | undefined;
      do { const next = await page({ group, limit: 3, cursor }); paged.push(...next.entries); cursor = next.next ?? undefined; } while (cursor);
      expect(paged, group).toEqual(whole);
      expect(whole, group).toEqual(all.filter((candidate) => whole.some((own) => own.key === candidate.key)));
    }
    const groups = await Promise.all((["approvals", "ownership", "commands", "access"] as const).map(async (group) => (await page({ group })).entries.length));
    expect(groups.reduce((sum, count) => sum + count)).toBe(all.length);
  });

  it("keeps the counts of a cancel run, for this release and the one before", async () => {
    await w.observe(working("canceled")); const { id } = await w.task("canceled");
    const counts = { requested: 3, canceled: 2, refused: 0, failed: 1 };
    await recordCancelRelatedAudit(w.bob, id, { runId: randomUUID(), ...counts }, { orm: w.orm });
    expect((await trail("canceled", "commands")).entries).toMatchObject([{ kind: "task.cancel.related", subjectId: id, taskId: id, agentId: w.agentId, surface: "web", data: counts }]);
  });

  it("tells an import from a change made on the command line", async () => {
    const registry = (reason: "registry-import" | "provisioning") => new DatabaseAuditLog(w.orm.em.fork()).append(w.org, systemActor(reason), { action: "agent.registered", targetId: w.agentId, agentId: w.agentId });
    await registry("registry-import"); await registry("provisioning");
    const found = (await page({ group: "access" })).entries.filter((candidate) => candidate.kind === "agent.registered");
    expect(found.slice(0, 2).map((candidate) => [candidate.actorUserId, candidate.data.reason])).toEqual([[null, "provisioning"], [null, "registry-import"]]);
  });

  it("names the people and agents that a change of access is about, those that are gone included", async () => {
    const [dana, removed] = [await w.operator("dana"), await new DatabaseAgentRegistry({ orm: w.orm, legacyFilePath: "absent", environmentUrls: () => [] }).as(w.admin).add("https://gone.test/card")];
    await w.orm.em.fork().nativeUpdate(AgentEntity, { id: removed.id }, { enabled: false });
    await peopleService({ orm: w.orm }).deactivate(w.admin, w.org, dana.membershipId);
    const latest = await page({ limit: 1 });
    expect(latest.entries).toMatchObject([{ kind: "member.deactivated", data: { userId: dana.userId } }]);
    expect(latest.people).toEqual({ [w.admin.userId]: "admin", [dana.userId]: "dana", [dana.membershipId]: "dana" });
    await grantService({ orm: w.orm }).grant(w.admin, w.org, { subjectType: "membership", subjectId: w.bob.membershipId, agentId: w.agentId, skillId: "public", permission: "read" });
    const { entries, people, agents } = await page({ group: "access" });
    const granted = entries.find((candidate) => candidate.kind === "access.granted")!;
    expect([granted.agentId, people[granted.data.subjectId as string]]).toEqual([w.agentId, "bob"]);
    expect(agents[removed.id]).toEqual({ name: "https://gone.test/card" });
  });

  it("adds the agent, the task's title and the way in after the six older columns of the CSV", async () => {
    await w.orm.em.fork().nativeUpdate(AgentEntity, { id: w.agentId }, { nickname: "=Agent, one" });
    try {
      const found = await page({ taskId: (await w.task("first")).id });
      const [header, ...lines] = auditCsv(found).trimEnd().split("\r\n");
      expect(header).toBe("time,kind,actor,task,subject,detail,agent,agent_id,task_title,surface");
      expect(lines.at(-1)).toMatch(new RegExp(`,"'=Agent, one",${w.agentId},start,ag-ui$`));
      expect(auditView(found, w.admin)).toMatchObject({ agents: { [w.agentId]: { name: "=Agent, one" } }, entries: [{ agentId: w.agentId, surface: "ag-ui" }] });
      const access = await page({ group: "access", limit: 1 });
      expect(auditCsv({ ...access, entries: access.entries.map((candidate) => ({ ...candidate, agentId: null })) }).trimEnd()).toMatch(/,,,,(web)?$/);
    } finally { await w.orm.em.fork().nativeUpdate(AgentEntity, { id: w.agentId }, { nickname: null }); }
  });
});
