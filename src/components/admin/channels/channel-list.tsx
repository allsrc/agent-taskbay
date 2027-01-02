"use client";

import Link from "next/link";
import type { Route } from "next";
import { ChevronRight, Mail, MessageSquare, MessagesSquare, Webhook, type LucideIcon } from "lucide-react";
import { Callout } from "@/components/patterns/data-display";
import { StatusDot } from "@/components/patterns/status";
import { CHANNEL_NAME, channelState } from "@/lib/channel-view";
import { MAX_OUTSIDE, type ChannelKind, type ChannelsPageView } from "@/shared/channel-types";
import { CHANNEL_FORMS } from "./forms";

const ICON: Readonly<Record<ChannelKind, LucideIcon>> = { slack: MessageSquare, teams: MessagesSquare, email: Mail, webhook: Webhook };
const GUIDE = "https://github.com/allsrc/agent-taskbay/blob/main/docs/guides/notifications.md";
export const HowTo = () => <a href={GUIDE} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">How to</a>;

const WORD: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "email", webhook: "a webhook" };
const sentence = (words: string[]) => { const text = words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words.join(""); return text[0]!.toUpperCase() + text.slice(1); };
const FEW = 5;

/** One line per channel that the operator allows or that was set up, and what else there could be. */
export function ChannelList({ page: { channels, anyAllowed, unattended, largeAudiences } }: { page: ChannelsPageView }) {
  const shown = channels.filter(({ allowed, state }) => allowed || state !== "not_set_up");
  // A kind without a form is one that this release cannot do.
  const possible = channels.filter((channel) => !shown.includes(channel) && CHANNEL_FORMS[channel.kind]).map(({ kind }) => WORD[kind]);
  return (
    <div className="space-y-4">
      {shown.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card" aria-label="Channels">
          {shown.map((channel) => {
            const Icon = ICON[channel.kind], { text, tone, next } = channelState(channel, { unattended: unattended.includes(channel.kind) });
            return (
              <li key={channel.kind}>
                <Link href={`/admin/channels/${channel.kind}` as Route} className="flex items-center gap-3 px-4 py-3.5 transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                  <Icon className="size-5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{CHANNEL_NAME[channel.kind]}</span>
                    <span className="flex items-baseline gap-2 text-sm text-muted-foreground"><StatusDot tone={tone} /><span className="min-w-0 break-words">{text}</span></span>
                  </span>
                  {next && <span className="shrink-0 text-sm font-medium">{next}</span>}
                  <ChevronRight className="size-4 shrink-0 text-subtle-foreground" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {possible.length > 0 && <p className="text-sm text-muted-foreground">{anyAllowed ? `Also possible: ${possible.join(", ")}.` : `${sentence(possible)} can be added to this installation.`} <HowTo /></p>}
      {largeAudiences.length > 0 && (
        <Callout tone="warning" title={largeAudiences.length === 1 ? "Approvals of one agent are announced in Taskbay only" : `Approvals of ${largeAudiences.length} agents are announced in Taskbay only`}>
          More than {MAX_OUTSIDE} people would get each message. Choose a smaller approval team on the page of the agent:{" "}
          {largeAudiences.slice(0, FEW).map(({ agentId, name, people }, index) => (
            <span key={agentId}>{index > 0 && ", "}<Link href={`/agents/${agentId}` as Route} className="text-foreground underline underline-offset-4"><bdi>{name}</bdi></Link> ({people})</span>
          ))}{largeAudiences.length > FEW && ` and ${largeAudiences.length - FEW} more`}.
        </Callout>
      )}
    </div>
  );
}
