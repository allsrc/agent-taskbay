"use client";

import { Page } from "@/components/console/page";
import { ChannelList } from "@/components/admin/channels/channel-list";
import { ChannelsLoaded } from "@/components/admin/channels/channels-loaded";

export default function ChannelsPage() {
  return (
    <Page title="Channels" description="How people hear outside Taskbay that something needs them. In Taskbay everyone gets their notifications anyway.">
      <div className="max-w-3xl"><ChannelsLoaded>{({ page }) => <ChannelList page={page} />}</ChannelsLoaded></div>
    </Page>
  );
}
