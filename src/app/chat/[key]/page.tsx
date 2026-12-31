import { viewerId } from "@/app/chat/viewer";
import { Conversation } from "@/components/chat/conversation";

export default async function ConversationPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return <Conversation conversationKey={key} viewerId={await viewerId()} />;
}
