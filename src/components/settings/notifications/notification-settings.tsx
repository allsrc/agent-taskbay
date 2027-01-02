"use client";

import Link from "next/link";
import type { Route } from "next";
import { Callout } from "@/components/patterns/data-display";
import { Panel } from "@/components/patterns/layout";
import { useSession } from "@/components/session-context";
import { Button } from "@/components/ui/button";
import { ChannelRow } from "./channel-row";
import { QuietHoursRow } from "./quiet-hours";
import { useMyChannels } from "./use-my-channels";

/** Where a person is reached outside Taskbay, and with what. Nothing at all on an installation without such a way. */
export function NotificationSettings() {
  const { view, error, load, change } = useMyChannels(), admin = useSession().role === "admin";
  if (!view) return error ? <Callout tone="danger" className="mb-8" action={<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>}>{error}</Callout> : null;
  if (!view.anyAllowed) return null;
  const linked = view.channels.some(({ accountId }) => accountId);
  return (
    <Panel title="Notifications" description="Get them in other places too. These choices do not change what you see in Taskbay." className="mb-8">
      {view.channels.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other channel is connected. {admin ? <Link href={"/admin/channels" as Route} className="text-foreground underline underline-offset-4">Add one</Link> : "An administrator can add one."}</p>
      ) : (
        <div className="divide-y">
          {view.channels.map((channel) => <ChannelRow key={channel.kind} channel={channel} change={change} />)}
          {(linked || view.quietHours) && <QuietHoursRow quietHours={view.quietHours} change={change} />}
        </div>
      )}
    </Panel>
  );
}
