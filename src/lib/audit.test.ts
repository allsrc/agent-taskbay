import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS } from "../shared/audit-actions";
import { auditParams, describeEntry } from "./audit";
import { formatDateTime } from "./format-time";
import type { AuditEntryView } from "@/shared/audit-types";

const names = { people: { "u-alice": "Alice", "m-alice": "Alice", "u-bob": "Bob", "m-bob": "Bob", "u-cy": "Cy", "m-cy": "Cy" }, agents: { a: { name: "Deployer" } }, viewer: { userId: "u-bob", membershipId: "m-bob" } };
const entry = (over: Partial<AuditEntryView>): AuditEntryView => ({ key: "k", at: "2026-10-05T12:00:00Z", kind: "decision.approve", actorUserId: "u-alice", taskId: "t", agentId: "a", surface: null, subjectId: "s", data: {}, ...over });
const describeAs = (over: Partial<AuditEntryView>) => describeEntry(entry(over), names);
const say = (kind: string, data: AuditEntryView["data"] = {}, over: Partial<AuditEntryView> = {}) => describeAs({ kind, data, ...over }).summary;
const bySystem = { actorUserId: null };

describe("audit descriptions", () => {
  it("states who decided exactly what, with the content, revision and rationale", () => {
    const description = describeAs({ data: { title: "Delete staging", text: "Yes, delete staging-old", revision: 2, digest: "a".repeat(64), rationale: "Backups confirmed", delivery: "succeeded", observedTaskState: "TASK_STATE_COMPLETED", messageId: "decision-1" } });
    expect(description.summary).toBe("Alice approved “Delete staging”");
    expect(description.facts).toEqual([["Revision", `2 · ${"a".repeat(12)}`], ["Exact content", "Yes, delete staging-old"], ["Rationale", "Backups confirmed"],
      ["Delivery", "Delivered · task completed"], ["Message ID", "decision-1"]]);
  });
  it("names the agent, Taskbay or the viewer as the one who acted", () => {
    expect(say("decision.requested", { title: "Delete staging", actorType: "agent" }, bySystem)).toBe("The agent requested approval: “Delete staging”");
    expect(say("task.discovery.found", { actorType: "system" }, bySystem)).toBe("Taskbay found tasks of Deployer from outside Taskbay");
    expect(say("task.claimed", {}, { actorUserId: "u-bob" })).toBe("You claimed the task");
    expect(say("task.claimed", {}, { actorUserId: "u-gone" })).toBe("A former member claimed the task");
    expect(say("decision.expired", { title: "Rotate keys" }, bySystem)).toBe("“Rotate keys” expired without a decision");
  });
  it("covers ownership", () => {
    expect(say("task.assigned", { fromMembershipId: "m-cy", toMembershipId: "m-bob" })).toBe("Alice assigned the task to you (was Cy)");
    expect(say("task.due_set", { dueAt: "2026-10-06T00:00:00Z" })).toBe(`Alice set the due time to ${formatDateTime("2026-10-06T00:00:00Z")}`);
    expect(say("task.escalated", { fromMembershipId: "m-alice", toMembershipId: "m-bob" }, bySystem)).toBe("Overdue task escalated from Alice to you");
    expect(say("task.escalated", { fromMembershipId: "m-alice", toMembershipId: null }, bySystem)).toMatch(/could not take it; Alice kept it/);
    expect(describeAs({ kind: "task.note_added" }).facts).toEqual([]);
  });
  it("covers each decision outcome and never invents content it was not given", () => {
    const data = { title: "T" };
    expect(say("decision.reject", data)).toBe("Alice rejected “T”");
    expect(say("decision.edit", data)).toBe("Alice edited and approved “T”");
    expect(say("decision.request_changes", data)).toBe("Alice asked for changes to “T”");
    expect(say("decision.delegate", { ...data, delegateMembershipId: "m-bob" })).toBe("Alice handed “T” to you");
    expect(describeAs({ kind: "decision.requested", data: { ...data, risk: "high" } }).facts).toContainEqual(["Risk", "high"]);
    expect(say("decision.approve")).toBe("Alice approved an approval request");
  });
  it("names the people, teams and permissions of changes to access", () => {
    expect(say("member.provisioned", { userId: "u-cy", role: "operator" })).toBe("Alice added Cy with the role operator");
    expect(say("member.role_changed", { userId: "u-cy", previousRole: "viewer", role: "operator" })).toBe("Alice changed the role of Cy from viewer to operator");
    expect(say("member.deactivated", { userId: "u-cy" })).toBe("Alice deactivated Cy");
    expect(say("member.reactivated", {}, { subjectId: "m-cy" }), "an older entry names the person by its subject").toBe("Alice reactivated Cy");
    expect(say("team.created", { teamName: "Ops" })).toBe("Alice created the team “Ops”");
    expect(say("team.renamed", { previousName: "Ops", teamName: "Platform" })).toBe("Alice renamed the team “Ops” to “Platform”");
    expect(say("team.member_added", { teamName: "Ops", membershipId: "m-bob" })).toBe("Alice added you to the team “Ops”");
    expect(say("access.granted", { subjectType: "membership", subjectId: "m-cy", permission: "operate", skillId: "deploy" })).toBe("Alice gave Cy read and operate access to Deployer for the skill “deploy”");
    expect(say("access.granted", { subjectType: "organization", subjectId: "o", permission: "read", skillId: null })).toBe("Alice gave everyone in the organization read access to Deployer");
    expect(say("access.revoked", { subjectType: "team", subjectId: "x", teamName: "Ops", permission: "read" })).toBe("Alice took read access to Deployer away from the team “Ops”");
  });
  it("words what you did to yourself, and what others did to you", () => {
    const you = { actorUserId: "u-bob" }, bob = { membershipId: "m-bob" };
    expect(say("team.member_added", { ...bob, teamName: "Ops" }, you)).toBe("You added yourself to the team “Ops”");
    expect(say("team.member_removed", { ...bob, teamName: "Ops" }, you)).toBe("You removed yourself from the team “Ops”");
    expect(say("access.granted", { subjectType: "membership", subjectId: "m-bob", permission: "operate" }, you)).toBe("You gave yourself read and operate access to Deployer");
    expect(say("member.provisioned", { userId: "u-bob", role: "admin" }, you)).toBe("You added yourself with the role admin");
    expect(say("member.role_changed", { userId: "u-bob", previousRole: "admin", role: "viewer" }, you)).toBe("You changed your own role from admin to viewer");
    expect(say("member.role_changed", { userId: "u-bob", previousRole: "viewer", role: "admin" })).toBe("Alice changed your role from viewer to admin");
    expect(say("task.assigned", { fromMembershipId: "m-bob", toMembershipId: "m-bob" }, you)).toBe("You assigned the task to yourself (was you)");
    expect(say("task.assigned", { toMembershipId: "m-cy" }, you)).toBe("You assigned the task to Cy");
  });
  it("names the agent and the value of changed settings", () => {
    expect(say("agent.nickname.set", { nickname: "Robo" })).toBe("Alice gave Deployer the nickname “Robo”");
    expect(say("task.discovery.mode_changed", { mode: "auto" })).toBe("Alice set task discovery for Deployer to “Automatic”");
    expect(say("task.discovery.history_changed", { days: 30 })).toBe("Alice set task discovery for Deployer to include tasks finished in the last 30 days");
    expect(say("notification.test_sent", {}, { agentId: null })).toBe("Alice sent a test notification");
    expect(say("push.cleanup", { removed: 1 }, bySystem)).toBe("Taskbay removed 1 leftover push registration from Deployer");
    expect(say("escalation.policy_saved", { enabled: true, targetMembershipId: "m-cy" }, { agentId: null })).toBe("Alice set overdue tasks of all agents to go to Cy");
    expect(say("escalation.policy_saved", { enabled: false, targetMembershipId: "m-cy" })).toBe("Alice turned off the escalation rule for overdue tasks of Deployer");
  });
  it("lists what changed in the settings of a channel, and of a secret only that it is new", () => {
    expect(describeAs({ kind: "channel.saved", data: { channel: "email", changes: { host: { from: "smtp.example.com", to: "smtp.example.net" }, user: { from: null, to: "taskbay" }, domains: { from: ["a.test"], to: ["a.test", "b.test"] } }, secrets: ["password"] } }).facts)
      .toEqual([["Mail server", "smtp.example.net (was smtp.example.com)"], ["User name", "taskbay (was none)"], ["Allowed domains", "a.test, b.test (was a.test)"], ["New secret", "Password"]]);
  });
  it("words what happened to the channels, and how much of an agent may be shown there", () => {
    const you = { actorUserId: "u-bob" }, slack = { channel: "slack" };
    expect(say("channel.saved", slack)).toBe("Alice saved the settings of Slack");
    expect([say("channel.saved", { ...slack, turnedOn: true }), say("channel.saved", { ...slack, turnedOn: true, secrets: ["botToken"] })]).toEqual(["Alice turned on Slack", "Alice saved the settings of Slack"]);
    expect(say("channel.broken", { ...slack, problem: "token_revoked" }, bySystem)).toBe("Taskbay found that Slack stopped working");
    expect([say("channel.linked", slack), say("channel.linked", slack, you)]).toEqual(["Alice linked their account in Slack", "You linked your account in Slack"]);
    expect([say("channel.unlinked", { ...slack, membershipId: "m-bob" }, you), say("channel.unlinked", { ...slack, membershipId: "m-cy" })]).toEqual(["You removed your link to Slack", "Alice removed the link of Cy to Slack"]);
    expect(say("channel.click_refused", { ...slack, refusal: "late", membershipId: "m-cy" }, bySystem)).toBe("Taskbay did not count a press by Cy in Slack: it came too late");
    expect([say("agent.approval_team_changed", { teamName: "Finance" }), say("agent.approval_team_changed")]).toEqual(["Alice set approvals of Deployer to tell the team “Finance” first", "Alice set approvals of Deployer to tell everyone who can review"]);
    expect([say("agent.share_action_changed", { from: "never", to: "unstated" }), say("agent.share_action_changed", { from: "stated", to: "never" })]).toEqual([
      "Alice allowed approvals of Deployer to be shown and decided in Slack and Teams, also when the agent does not say how high the risk is", "Alice stopped showing titles and actions of Deployer in Slack and Teams"]);
    expect(describeAs({ surface: "slack", data: { title: "T", externalId: "U1" } }).facts).toEqual([["Via", "Slack"], ["Outside account", "U1"]]);
    expect(describeAs({ data: { title: "T", risk: "unstated" } }).facts, "never filled in").toEqual([["Risk", "not stated"]]);
  });
  it("says in which chat somebody decided, and that a rejection had no reason", () => {
    const press = { title: "Refund", externalId: "U1", revision: 2 };
    expect([say("decision.approve", press, { surface: "slack" }), say("decision.reject", press, { surface: "teams" }), say("decision.approve", press)]).toEqual(["Alice approved “Refund” in Slack", "Alice rejected “Refund” in Teams", "Alice approved “Refund”"]);
    expect(describeAs({ kind: "decision.reject", surface: "slack", data: { ...press, rationale: "" } }).facts).toEqual([["Revision", "2"], ["Rationale", "No reason given"], ["Via", "Slack"], ["Outside account", "U1"]]);
    for (const [kind, data] of [["decision.approve", { rationale: "" }], ["decision.reject", {}]] as const) expect(describeAs({ kind, data }).facts, "nothing that the entry does not say").toEqual([]);
  });
  it("tells a typed message, an approved text and a held message apart", () => {
    const sent = { commandId: "c", messageId: "m", delivery: "succeeded" };
    const typed = describeAs({ kind: "task.send.accepted", data: sent, surface: "ag-ui" });
    expect(typed.summary).toBe("Alice sent a message to Deployer");
    expect(typed.facts).toEqual([["Delivery", "Delivered"], ["Message ID", "m"], ["Command ID", "c"], ["Via", "AG-UI"]]);
    expect(say("task.send.accepted", { ...sent, decisionId: "d" })).toBe("Text sent to Deployer by Alice's approval");
    expect(say("task.send.accepted", { ...sent, decisionId: "d" }, { actorUserId: "u-bob" })).toBe("Text sent to Deployer by your approval");
    expect(say("task.send.accepted", { ...sent, delivery: "uncertain" })).toBe("Alice sent a message to Deployer (delivery unknown)");
    const held = describeAs({ ...bySystem, kind: "task.send.held", data: { ...sent, delivery: "rejected", errorKind: "approval_open", senderUserId: "u-cy", reason: "command-dispatch" } });
    expect(held.summary).toBe("Taskbay held back a message from Cy to Deployer: an approval opened first");
    expect(held.facts[0]).toEqual(["Delivery", "Held back by Taskbay: an approval opened first"]);
    const heldBack = { ...sent, delivery: "rejected", errorKind: "approval_open" };
    expect(say("task.send.accepted", heldBack), "the agent never saw it, so it did not refuse it").toBe("Alice sent a message to Deployer (held back)");
    expect(say("task.send.accepted", { ...heldBack, decisionId: "d" })).toBe("Text sent to Deployer by Alice's approval (held back)");
    expect(say("task.send.held", { ...heldBack, decisionId: "d", senderUserId: "u-alice" }, bySystem), "who approved a text did not write it")
      .toBe("Taskbay held back the text for Deployer that Alice approved: something else was asked first");
    expect(describeAs({ ...bySystem, kind: "task.send.held", data: { ...heldBack, decisionId: "d", senderUserId: "u-alice" } }).facts[0]).toEqual(["Delivery", "Held back by Taskbay: something else was asked first"]);
    expect(describeAs({ kind: "task.send.accepted", data: { delivery: "rejected", errorKind: "task_not_found" } }).facts).toEqual([["Delivery", "Refused by the agent (task not found)"]]);
  });
  it("has a sentence for every action, also when the entry holds nothing else", () => {
    for (const action of AUDIT_ACTIONS) {
      const bare = describeEntry(entry({ kind: action, agentId: null, taskId: null, subjectId: null }), { people: {}, agents: {}, viewer: names.viewer }).summary;
      expect(bare, action).toMatch(/^(A former member |an approval request |Overdue task )/);
      expect(bare, action).not.toMatch(/undefined|null|NaN|“”|[a-z]\.[a-z]|_/);
      expect(bare, `${action} needs its own words`).not.toContain(":".concat(" ", action.replace(/[._]+/g, " ")));
    }
  });
  it("words the names of older releases, and an action it does not know", () => {
    expect(say("team.disableTeam")).toBe("Alice disabled a team");
    expect(say("access.granted")).toBe("Alice gave someone access to Deployer");
    expect(say("future.thing_happened")).toBe("Alice: future thing happened");
  });
  it("builds minimal query strings", () => {
    expect(auditParams({}).toString()).toBe("");
    expect(auditParams({ taskId: "t", group: "approvals", limit: 25 }).toString()).toBe("taskId=t&group=approvals&limit=25");
    expect(auditParams({ group: "all", since: "2026-10-05T00:00:00Z" }).get("since")).toBe("2026-10-05T00:00:00.000Z");
  });
});
