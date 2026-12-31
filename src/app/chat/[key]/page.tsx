import { viewerId } from "@/app/chat/viewer";
import { Conversation } from "@/components/chat/conversation";

export default async function ConversationPage() {
  return <Conversation viewerId={await viewerId()} />;
}
