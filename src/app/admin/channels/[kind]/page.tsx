"use client";

import { use } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowLeft, BellOff } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { ChannelPage } from "@/components/admin/channels/channel-page";
import { ChannelsLoaded } from "@/components/admin/channels/channels-loaded";
import { Page } from "@/components/console/page";
import { buttonVariants } from "@/components/ui/button";
import { CHANNEL_NAME } from "@/lib/channel-view";
import type { ChannelKind } from "@/shared/channel-types";

const ALL = "/admin/channels" as Route;
const isKind = (name: string): name is ChannelKind => Object.hasOwn(CHANNEL_NAME, name);

export default function OneChannelPage({ params }: { params: Promise<{ kind: string }> }) {
  const { kind } = use(params);
  if (!isKind(kind)) return <EmptyState icon={BellOff} heading="h1" title="There is no such channel" action={<Link href={ALL} className={buttonVariants({ variant: "outline" })}>All channels</Link>} />;
  return (
    <Page title={CHANNEL_NAME[kind]} eyebrow={<Link href={ALL} className="flex w-fit items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"><ArrowLeft className="size-4" /> Channels</Link>}>
      <ChannelsLoaded>{({ page, change }) => <ChannelPage key={kind} channel={page.channels.find((channel) => channel.kind === kind)!} page={page} change={change} />}</ChannelsLoaded>
    </Page>
  );
}
