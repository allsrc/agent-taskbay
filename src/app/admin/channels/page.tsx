"use client";

import { Page } from "@/components/console/page";
import { NotificationChannelSettings } from "@/components/notification-channel-settings";

export default function ChannelPage() {
  return (
    <Page title="Notification channel" description="Everyone gets notifications in the console. A signed webhook, for example into a team chat, can receive a copy of each one.">
      <div className="max-w-3xl"><NotificationChannelSettings /></div>
    </Page>
  );
}
