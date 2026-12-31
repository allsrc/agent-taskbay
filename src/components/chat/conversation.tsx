"use client";

import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { EmptyState } from "@/components/a2a/primitives";
import { ChatView } from "@/components/chat/chat-view";
import { useHasConversation } from "@/components/chat/use-has-conversation";
import { PageMessage } from "@/components/console/page";
import { ScreenTitle } from "@/components/navigation/screen-title";
import { buttonVariants } from "@/components/ui/button";

/** `/chat/<key>`: one conversation, once the server has said whether it exists. */
export function Conversation({ conversationKey, viewerId }: { conversationKey: string; viewerId: string | undefined }) {
  const has = useHasConversation(conversationKey);
  if (has) return <ChatView conversationKey={conversationKey} viewerId={viewerId} />;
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
