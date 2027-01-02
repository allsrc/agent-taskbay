import type { AgentApprovalsView } from "@/shared/agent-approvals";
import { MAX_OUTSIDE, type PersonalChannelKind, type ShareAction, type ToldView } from "@/shared/channel-types";
import { isolate } from "@/shared/isolate";
import { problemText } from "./channel-problems";
import { formatClock } from "./format-time";

const NAME: Readonly<Record<PersonalChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "email" };
const WHERE: Readonly<Record<PersonalChannelKind, string>> = { slack: "in Slack", teams: "in Teams", email: "by email" };
const list = (words: readonly string[]) => words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join("");

// ---- who was told about one approval

type Told = ToldView["sent"][number];
/** What stands after the name: where somebody was written to, and when, or why not. Nobody knows more about a mail than that a server took it. */
export function toldText({ channel, state, sentAt, dueAt, errorCode }: Told, now = Date.now()): string {
  const name = NAME[channel], problem = errorCode && problemText(errorCode, { kind: channel });
  switch (state) {
    case "sent": return `${name}, ${channel === "email" ? "accepted by the mail server " : ""}${formatClock(sentAt!, now)}`;
    case "not_needed": return `${name}, not needed any more`;
    case "not_sent": return `${name}, not sent${problem ? `: ${problem}` : ""}`;
    // A time is a promise only where a rule says it. After a fault nobody knows when the next attempt works.
    case "waiting": return `${name}, waiting${dueAt && (errorCode === "quiet_hours" || errorCode === "many_cards") && Date.parse(dueAt) > now ? ` until ${formatClock(dueAt, now)} (${problem})` : ""}`;
  }
}

// ---- who is told about the next one of an agent

/** "Anna", "Anna, Ben and Cem", "Anna, Ben and 4 others". */
const names = ({ people, total }: AgentApprovalsView) => list(total > 3 ? [...people.slice(0, 2).map(({ name }) => isolate(name)), `${total - 2} others`] : people.map(({ name }) => isolate(name)));

/** Who is told now, and who of them outside Taskbay. `choosing`: for an administrator, below what they chose. */
export function audienceText(view: AgentApprovalsView, choosing: boolean): string {
  if (view.why === "nobody" || !view.total) return "Nobody can review approvals of this agent now.";
  const who = choosing ? `Now this tells ${names(view)}.` : `New approvals of this agent tell ${names(view)}${view.why === "team" ? " first" : ""}.`;
  if (!view.kinds.length || view.total > MAX_OUTSIDE) return who;
  const reached = view.kinds.flatMap((kind) => { const count = view.people.filter(({ channels }) => channels.includes(kind)).length; return count ? [{ count, where: WHERE[kind] }] : []; });
  if (view.total === 1) return `${who} ${reached.length ? `Reached ${list(reached.map(({ where }) => where))}.` : "Not reached outside Taskbay yet."}`;
  if (!reached.length) return `${who} None of them is reached outside Taskbay yet.`;
  const [first, ...rest] = reached;
  return `${who} ${list([`${first.count} of them ${first.count === 1 ? "is" : "are"} reached ${first.where}`, ...rest.map(({ count, where }) => `${count} ${where}`)])}.`;
}
/** Where one person is reached. */
export const reachText = (channels: readonly PersonalChannelKind[]) => channels.length ? list(channels.map((kind) => NAME[kind])) : "Taskbay only";

/** What does not work as an administrator may expect, and what helps. */
export function audienceWarning(view: AgentApprovalsView): string | null {
  const { choice, why, total, kinds } = view, team = choice?.team, many = kinds.length > 0 && total > MAX_OUTSIDE;
  const silent = "so nobody gets a message outside Taskbay.";
  if (team && why !== "team") return `${team.enabled ? `Nobody in ${isolate(team.name)} can review this agent now.` : `The team ${isolate(team.name)} is disabled.`} Everyone who can review is told instead.${many ? ` Those are ${total} people, ${silent}` : ""}`;
  if (!many) return null;
  return team ? `${total} people of this team can review this agent, ${silent} Choose a smaller one.` : `${total} people can review this agent and no team is set, ${silent} Choose a team.`;
}
/** After the team, when there are too many others to write to. */
export const laterText = ({ why, kinds, total, others }: AgentApprovalsView) => why === "team" && others > 0 && kinds.length > 0 && total + others > MAX_OUTSIDE ? `After that time the other ${others} are told in Taskbay only.` : null;

export const SHARE_LABEL: Readonly<Record<ShareAction, string>> = { never: "Never", stated: "When the agent says the risk is low or medium", unstated: "Also when the agent does not say" };
export const chatsOf = ({ kinds }: Pick<AgentApprovalsView, "kinds">) => kinds.filter((kind) => kind !== "email");
/** The same for people who cannot change it. */
export function shareText({ kinds, shareAction }: AgentApprovalsView): string {
  if (shareAction === "never") return "They are decided in Taskbay.";
  return `They can also be decided ${list(chatsOf({ kinds }).map((kind) => WHERE[kind]))}, unless the agent ${shareAction === "stated" ? "says that the risk is high or does not say how high it is" : "says that the risk is high"}.`;
}
