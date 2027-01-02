import { currentAuditAction, type AuditAction } from "@/shared/audit-actions";
import type { AuditEntryView, AuditGroup, AuditPageView } from "@/shared/audit-types";
import { stateLabel } from "@/shared/task-view";
import { shortDigest } from "./approvals";
import { DISCOVERY_MODES } from "./browse-tasks";
import { channelField } from "./channel-view";
import { formatDateTime } from "./format-time";
import { heldReason } from "./held-reason";

export const GROUP_LABEL: Record<AuditGroup, string> = { all: "All", approvals: "Approvals", ownership: "Ownership & notes", commands: "Messages sent", access: "Access & identity" };

export interface AuditDescription {
  /** One plain-language sentence naming who did what. */
  summary: string;
  /** Exact facts behind it, shown on demand: the content decided, the rationale, the revision and its digest, how it was delivered. */
  facts: Array<[label: string, value: string]>;
}

/** What the page says about the IDs in its entries. */
export type AuditNames = Pick<AuditPageView, "people" | "agents"> & { viewer: Pick<AuditPageView["viewer"], "userId" | "membershipId"> };

/** The words of one entry. Each says something true, if less, when the entry holds less: older releases stored little. */
interface Words {
  /** Who acted: "You", a name, "The agent" or "Taskbay". Starts a sentence. */
  actor: string;
  /** The agent the entry is about. */
  agent: string;
  /** The approval request, by its title. */
  request: string;
  /** A person by the field that holds their user or membership ID, or else `unknown`. */
  person(field: string, unknown?: string): string;
  /** The same for the person something was done to: "yourself" when you did it. */
  whom(field: string): string;
  /** The person whose membership the entry is about, like `whom`. */
  member: string;
  /** The team with its name, or just "a team". */
  team: string;
  has(field: string): boolean;
  text(field: string): string | undefined;
  number(field: string): number;
}

const count = (value: number, one: string, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;
/** Who a grant is for. */
const grantee = (w: Words) => w.text("subjectType") === "organization" ? "everyone in the organization"
  : w.text("subjectType") === "team" ? (w.has("teamName") ? w.team : "a team") : w.whom("subjectId");
const access = (w: Words) => `${w.text("permission") === "operate" ? "read and operate" : "read"} access to ${w.agent}${w.has("skillId") ? ` for the skill “${w.text("skillId")}”` : ""}`;

/** Why Taskbay held back what the entry is about. Only the text of an approval has a decision. */
const held = (w: Words) => heldReason(w.text("errorKind"), w.has("decisionId"));
/** Added to what was sent while it did not arrive. An older entry says nothing about it. */
const NOT_THERE: Record<string, string> = { pending: " (still queued)", dispatching: " (on its way)", failed: " (not delivered)", rejected: " (not accepted)", uncertain: " (delivery unknown)" };
const arrived = (w: Words) => (held(w) ? " (held back)" : NOT_THERE[w.text("delivery") ?? ""] ?? "");
/** Whose role it is. */
const theRole = ({ member }: Words) => (member === "yourself" ? "your own role" : member === "you" ? "your role" : `the role of ${member}`);
const was = (w: Words) => (w.has("fromMembershipId") ? ` (was ${w.person("fromMembershipId")})` : "");

const CHANNEL: Record<string, string> = { webhook: "the webhook", slack: "Slack", teams: "Teams", email: "email" };
const channel = (w: Words) => CHANNEL[w.text("channel") ?? ""] ?? "a channel";
/** Why a press in a chat did not count. */
const REFUSED: Record<string, string> = { late: "it came too late", outdated: "it was about an older version", already_decided: "somebody had decided already", expired: "the approval had run out",
  not_allowed: "the person may not decide this", console_only: "this has to be decided in Taskbay", not_linked: "the account is not linked any more", unknown_card: "it did not come from that person's own card",
  channel_off: "the channel was off", failed: "something went wrong" };
const SHARED: Record<string, string> = { stated: "when the agent says that the risk is low or medium", unstated: "also when the agent does not say how high the risk is" };

const SENTENCE: Record<AuditAction, (words: Words) => string> = {
  "session.started": ({ actor }) => `${actor} signed in`,
  "session.ended": ({ actor }) => `${actor} signed out`,
  "identity.provisioned": ({ actor, member }) => `${actor} set up access for ${member}`,
  "identity.relinked": ({ actor }) => `${actor} signed in with an Object ID for the first time`,
  "member.provisioned": (w) => `${w.actor} added ${w.member}${w.has("role") ? ` with the role ${w.text("role")}` : ""}`,
  "member.role_changed": (w) => `${w.actor} changed ${theRole(w)}${w.has("role") ? `${w.has("previousRole") ? ` from ${w.text("previousRole")}` : ""} to ${w.text("role")}` : ""}`,
  "member.deactivated": ({ actor, member }) => `${actor} deactivated ${member}`,
  "member.reactivated": ({ actor, member }) => `${actor} reactivated ${member}`,
  "team.created": ({ actor, team }) => `${actor} created ${team}`,
  "team.renamed": (w) => (w.has("previousName") && w.has("teamName") ? `${w.actor} renamed the team “${w.text("previousName")}” to “${w.text("teamName")}”` : `${w.actor} renamed ${w.team}`),
  "team.disabled": ({ actor, team }) => `${actor} disabled ${team}`,
  "team.enabled": ({ actor, team }) => `${actor} enabled ${team} again`,
  "team.member_added": (w) => `${w.actor} added ${w.whom("membershipId")} to ${w.team}`,
  "team.member_removed": (w) => `${w.actor} removed ${w.whom("membershipId")} from ${w.team}`,
  "access.granted": (w) => `${w.actor} gave ${grantee(w)} ${w.has("permission") ? access(w) : `access to ${w.agent}`}`,
  "access.revoked": (w) => `${w.actor} took ${w.has("permission") ? access(w) : `access to ${w.agent}`} away from ${grantee(w)}`,
  "agent.registered": ({ actor, agent }) => `${actor} connected ${agent}`,
  "agent.removed": ({ actor, agent }) => `${actor} removed ${agent}`,
  "agent.nickname.set": (w) => `${w.actor} gave ${w.agent} ${w.has("nickname") ? `the nickname “${w.text("nickname")}”` : "a nickname"}`,
  "agent.nickname.cleared": ({ actor, agent }) => `${actor} removed the nickname of ${agent}`,
  "agent.stream_replay.enabled": ({ actor, agent }) => `${actor} turned on “Agent replays chunks on reconnect” for ${agent}`,
  "agent.stream_replay.disabled": ({ actor, agent }) => `${actor} turned off “Agent replays chunks on reconnect” for ${agent}`,
  "agent.extension.override": ({ actor, agent }) => `${actor} allowed sending to ${agent} without an extension it requires`,
  "agent.extension.override.removed": ({ actor, agent }) => `${actor} stopped sending to ${agent} without an extension it requires`,
  "credential.rotated": ({ actor, agent }) => `${actor} saved a new credential for ${agent}`,
  "credential.revoked": ({ actor, agent }) => `${actor} removed the credential for ${agent}`,
  "push.cleanup": (w) => `${w.actor} removed ${w.has("removed") ? count(w.number("removed"), "leftover push registration") : "leftover push registrations"} from ${w.agent}`,
  "task.discovery.mode_changed": (w) => {
    const mode = DISCOVERY_MODES.find((candidate) => candidate.value === w.text("mode"));
    return `${w.actor} ${mode ? `set task discovery for ${w.agent} to “${mode.label}”` : `changed task discovery for ${w.agent}`}`;
  },
  "task.discovery.history_changed": (w) => `${w.actor} set task discovery for ${w.agent} to include tasks finished in the last ${count(w.number("days"), "day")}`,
  "notification.test_sent": ({ actor }) => `${actor} sent a test notification`,
  "task.discovery.tracked": ({ actor, agent }) => `${actor} started to track a task of ${agent} from outside Taskbay`,
  "task.discovery.found": ({ actor, agent }) => `${actor} found tasks of ${agent} from outside Taskbay`,
  "task.discovery.paused": ({ actor, agent }) => `${actor} paused task discovery for ${agent}`,
  // An approval's text was written by the agent or a proposer. Whoever approved it did not type it.
  "task.send.accepted": (w) => (w.has("decisionId") ? `Text sent to ${w.agent} by ${w.actor === "You" ? "your" : `${w.actor}'s`} approval${arrived(w)}` : `${w.actor} sent a message to ${w.agent}${arrived(w)}`),
  "task.send.held": (w) => `${w.actor} held back ${w.has("decisionId") ? `the text for ${w.agent} that ${w.person("senderUserId")} approved` : `a message from ${w.person("senderUserId")} to ${w.agent}`}${held(w) ? `: ${held(w)}` : ""}`,
  "task.cancel.accepted": (w) => `${w.actor} asked ${w.agent} to cancel the task${arrived(w)}`,
  "task.cancel.related": (w) => `${w.actor} canceled ${w.number("canceled")} of ${count(w.number("requested"), "task")} in one go`,
  "task.claimed": ({ actor }) => `${actor} claimed the task`,
  "task.released": (w) => `${w.actor} released the task${was(w)}`,
  "task.assigned": (w) => `${w.actor} assigned the task to ${w.whom("toMembershipId")}${was(w)}`,
  "task.due_set": (w) => `${w.actor} set the due time${w.has("dueAt") ? ` to ${formatDateTime(w.text("dueAt")!)}` : ""}`,
  "task.due_cleared": ({ actor }) => `${actor} cleared the due time`,
  "task.escalated": (w) => (w.has("toMembershipId") ? `Overdue task escalated from ${w.person("fromMembershipId", "nobody")} to ${w.person("toMembershipId")}`
    : `Overdue task escalated, but the target could not take it; ${w.person("fromMembershipId", "nobody")} kept it`),
  "task.note_added": ({ actor }) => `${actor} added an internal note`,
  "escalation.policy_saved": (w) => {
    if (!w.has("targetMembershipId")) return `${w.actor} saved an escalation rule`;
    const about = w.has("agentId") ? `overdue tasks of ${w.agent}` : "overdue tasks of all agents";
    return w.text("enabled") === "false" ? `${w.actor} turned off the escalation rule for ${about}` : `${w.actor} set ${about} to go to ${w.person("targetMembershipId", "a chosen reviewer")}`;
  },
  "decision.requested": ({ actor, request }) => `${actor} requested approval: ${request}`,
  "decision.revised": ({ actor, request }) => `${actor} proposed a new version of ${request}`,
  "decision.approve": ({ actor, request }) => `${actor} approved ${request}`,
  "decision.edit": ({ actor, request }) => `${actor} edited and approved ${request}`,
  "decision.reject": ({ actor, request }) => `${actor} rejected ${request}`,
  "decision.request_changes": ({ actor, request }) => `${actor} asked for changes to ${request}`,
  "decision.delegate": (w) => `${w.actor} handed ${w.request} to ${w.whom("delegateMembershipId")}`,
  "decision.expired": ({ request }) => `${request} expired without a decision`,
  "decision.superseded": ({ request }) => `${request} was superseded and can no longer authorize anything`,
  "channel.saved": (w) => (w.has("turnedOn") && !w.has("changes") && !w.has("secrets") ? `${w.actor} turned on ${channel(w)}` : `${w.actor} saved the settings of ${channel(w)}`),
  "channel.turned_off": (w) => `${w.actor} turned off ${channel(w)}`,
  "channel.forgotten": (w) => `${w.actor} removed the settings, the secrets and all links of ${channel(w)}`,
  "channel.broken": (w) => `${w.actor} found that ${channel(w)} stopped working`,
  "channel.restored": (w) => `${w.actor} found that ${channel(w)} works again`,
  "channel.linked": (w) => `${w.actor} linked ${w.actor === "You" ? "your" : "their"} account in ${channel(w)}`,
  "channel.unlinked": (w) => (w.whom("membershipId") === "yourself" || !w.has("membershipId") ? `${w.actor} removed ${w.actor === "You" ? "your" : "their"} link to ${channel(w)}` : `${w.actor} removed the link of ${w.whom("membershipId")} to ${channel(w)}`),
  "channel.click_refused": (w) => `${w.actor} did not count a press${w.has("membershipId") ? ` by ${w.person("membershipId")}` : ""} in ${channel(w)}${REFUSED[w.text("refusal") ?? ""] ? `: ${REFUSED[w.text("refusal")!]}` : ""}`,
  "agent.approval_team_changed": (w) => `${w.actor} set approvals of ${w.agent} to tell ${w.has("teamName") ? `${w.team} first` : "everyone who can review"}`,
  "agent.share_action_changed": (w) => (SHARED[w.text("to") ?? ""] ? `${w.actor} allowed approvals of ${w.agent} to be shown and decided in Slack and Teams, ${SHARED[w.text("to")!]}`
    : `${w.actor} stopped showing titles and actions of ${w.agent} in Slack and Teams`),
};

/** An action this version of the console does not know, for example one written by a newer release. */
const humanized = (action: string) => action.replace(/[._]+/g, " ").toLowerCase();

const VIA: Record<string, string> = { web: "Console", "ag-ui": "AG-UI", slack: "Slack", teams: "Teams" };
const DELIVERY: Record<string, string> = { pending: "Queued", dispatching: "On its way", succeeded: "Delivered", failed: "Not delivered", uncertain: "Unknown: not sent again automatically", rejected: "Refused by the agent" };
/** Why Taskbay itself acted. The rest are clear from the sentence. */
const REASON: Record<string, string> = { provisioning: "Set up on the server", "registry-import": "Listed in the server's settings" };

function factsOf(entry: AuditEntryView): AuditDescription["facts"] {
  const text = (field: string) => { const value = entry.data[field]; return typeof value === "string" && value ? value : undefined; };
  const facts: AuditDescription["facts"] = [];
  const add = (label: string, value: string | undefined) => { if (value) facts.push([label, value]); };
  const { revision } = entry.data;
  const digest = text("digest");
  if (typeof revision === "number") add("Revision", `${revision}${digest ? ` · ${shortDigest(digest)}` : ""}`);
  else if (digest) add("Digest", shortDigest(digest));
  add(entry.kind === "decision.requested" ? "Proposed action" : "Exact content", text("text"));
  add("Rationale", text("rationale") ?? (entry.kind === "decision.reject" && entry.data.rationale === "" ? "No reason given" : undefined));
  add("Risk", text("risk") === "unstated" ? "not stated" : text("risk"));
  const expires = text("expiresAt");
  add("Expires", expires && formatDateTime(expires));
  if (entry.kind === "task.cancel.related")
    for (const key of ["requested", "canceled", "refused", "failed"]) add(key[0].toUpperCase() + key.slice(1), String(typeof entry.data[key] === "number" ? entry.data[key] : 0));
  const delivery = text("delivery"), problem = text("errorKind"), observed = text("observedTaskState");
  const heldFor = heldReason(problem, text("decisionId") !== undefined);
  if (delivery || heldFor) add("Delivery", `${heldFor ? `Held back by Taskbay: ${heldFor}` : DELIVERY[delivery!] ?? delivery}${problem && !heldFor ? ` (${humanized(problem)})` : ""}${observed ? ` · task ${stateLabel(observed).toLowerCase()}` : ""}`);
  add("Message ID", text("messageId"));
  add("Command ID", text("commandId"));
  add("Via", entry.surface ? VIA[entry.surface] ?? entry.surface : undefined);
  add("Outside account", text("externalId"));
  if (entry.kind === "channel.saved") {
    const { changes, secrets } = entry.data, value = (stored: unknown) => (Array.isArray(stored) ? stored.join(", ") : String(stored ?? "")) || "none";
    if (changes && typeof changes === "object") for (const [name, change] of Object.entries(changes as Record<string, { from?: unknown; to?: unknown }>)) add(channelField(name, text("channel")), `${value(change?.to)} (was ${value(change?.from)})`);
    if (Array.isArray(secrets)) add("New secret", secrets.map((name) => channelField(String(name))).join(", "));
  }
  add("Problem", text("problem"));
  const reason = text("reason");
  add("Reason", reason && REASON[reason]);
  return facts;
}

/**
 * Words an entry for people. The viewer is called "you". Only the fields the server returned are used, so an entry the viewer may see
 * never reveals more than its data holds.
 */
export function describeEntry(entry: AuditEntryView, { people, agents, viewer }: AuditNames): AuditDescription {
  const { data } = entry;
  const nameOf = (id: unknown, unknown: string) => typeof id !== "string" || !id ? unknown : id === viewer.userId || id === viewer.membershipId ? "you" : people[id] ?? unknown;
  const whom = (id: unknown) => { const name = nameOf(id, "someone"); return name === "you" && entry.actorUserId === viewer.userId ? "yourself" : name; };
  const actor = entry.actorUserId ? entry.actorUserId === viewer.userId ? "You" : people[entry.actorUserId] ?? "A former member" : data.actorType === "agent" ? "The agent" : "Taskbay";
  const text = (field: string) => { const value = data[field]; return value === null || value === undefined || value === "" ? undefined : String(value); };
  const { action } = currentAuditAction(entry.kind);
  const team = text("teamName");
  const title = text("title");
  const words: Words = {
    actor, text, has: (field) => (field === "agentId" ? entry.agentId !== null : text(field) !== undefined),
    agent: (entry.agentId && agents[entry.agentId]?.name) || "an agent",
    request: title ? `“${title}”` : "an approval request",
    person: (field, unknown = "someone") => nameOf(data[field], unknown),
    whom: (field) => whom(data[field]),
    member: whom(data.userId ?? entry.subjectId),
    team: team ? `the team “${team}”` : "a team",
    number: (field) => Number(data[field]) || 0,
  };
  const chat = action?.startsWith("decision.") && (entry.surface === "slack" || entry.surface === "teams") ? ` in ${VIA[entry.surface]}` : "";
  return { summary: action ? `${SENTENCE[action](words)}${chat}` : `${actor}: ${humanized(entry.kind)}`, facts: factsOf(entry) };
}

/** Filters that reach the API; empty values are omitted so the URL stays minimal. */
export function auditParams(filters: { taskId?: string; group?: AuditGroup; since?: string; until?: string; cursor?: string; limit?: number }) {
  const params = new URLSearchParams();
  if (filters.taskId) params.set("taskId", filters.taskId);
  if (filters.group && filters.group !== "all") params.set("group", filters.group);
  if (filters.since) params.set("since", new Date(filters.since).toISOString());
  if (filters.until) params.set("until", new Date(filters.until).toISOString());
  if (filters.cursor) params.set("cursor", filters.cursor);
  if (filters.limit) params.set("limit", String(filters.limit));
  return params;
}
