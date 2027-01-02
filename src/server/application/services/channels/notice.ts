import { oneLine } from "../../../domain/card-view";
import { sharesText } from "../../../domain/channel-model";
import type { NotificationKind } from "../../../domain/notification-model";
import type { ChannelPorts, Notice } from "../../ports/channels";

/** These ask for a decision, so a chat gets a card for them. */
export const ASKS_TO_DECIDE: ReadonlySet<NotificationKind> = new Set(["approval.requested", "approval.revised", "approval.assigned", "approval.unanswered", "approval.expiring"]);
/** So much of an agent's name stands in a title, which is also the line on a lock screen and the subject of a mail. */
const NAME = 60;
type Found = NonNullable<Awaited<ReturnType<ChannelPorts["notice"]>>>;

/**
 * A notification for a place outside Taskbay. Its title is in our own words with the name of the agent, and the same name is always a fact. The title
 * of an approval or a task is the only text of somebody else. It goes where the agent's switch allows it, and never into a mail.
 */
export function noticeOf(id: string, { kind, title, link, agent, approval, about }: Found, { origin, chat, probe }: { origin: string; chat: boolean; probe: boolean }): Notice {
  const name = agent && oneLine(agent.name, NAME);
  return {
    id, title: name ? `${title}: ${name}` : title, detail: chat && agent && sharesText(agent.shareAction) && about ? oneLine(about) : null,
    facts: [...(name ? [["Agent", name] as const] : []), ...(approval && ASKS_TO_DECIDE.has(kind) ? [["Risk", approval.risk === "unstated" ? "not stated" : approval.risk] as const,
      ["Expires", `${approval.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC`] as const] : [])],
    url: `${origin}${link}`, ...(probe ? { probe: true as const } : {}),
  };
}
