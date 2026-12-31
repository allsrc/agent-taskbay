"use client";

import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { ChatView } from "@/components/chat/chat-view";
import { useHasConversation } from "@/components/chat/use-has-conversation";
import { useShownConversation } from "@/components/chat/use-shown-conversation";
import { PageMessage } from "@/components/console/page";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { buttonVariants } from "@/components/ui/button";

/** The conversation in the address, once the server has said whether it exists, or a new one with `agentId`. */
export function Conversation({ agentId, viewerId }: { agentId?: string; viewerId: string | undefined }) {
  const { key, visit, adopt } = useShownConversation();
  const has = useHasConversation(key);
  if (key === undefined || has) return <ChatView key={visit} conversationKey={key} agentId={agentId} viewerId={viewerId} onAdopt={adopt} />;
  if (has === undefined) return <><ScreenTitle title="Conversation" /><PageMessage>Loading conversation…</PageMessage></>;
  return (
    <>
      <ScreenTitle title="Conversation not found" />
      <EmptyState icon={MessageSquare} heading="h1" title="Conversation not found" action={<Link href="/chat" className={buttonVariants({ variant: "outline" })}>Back to chat</Link>}>
        It may have been removed, or it belongs to an agent you can&apos;t see.
      </EmptyState>
    </>
  );
}
