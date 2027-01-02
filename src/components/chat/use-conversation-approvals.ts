"use client";

import { useEffect } from "react";
import type { ConversationApprovals } from "@/components/chat/composer-state";
import { useServerResource } from "@/lib/use-server-resource";

/** The longest wait a timer can hold; a later end is found by the reads in between. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The open approvals of a conversation and what they keep this person from sending, read once for all its tasks. Any task names the conversation. */
export function useConversationApprovals(localId: string | undefined) {
  const { data, refresh } = useServerResource<ConversationApprovals>(localId ? `/api/decisions?conversationOf=${encodeURIComponent(localId)}` : null);
  // Nothing announces the moment an approval expires, so ask again right after it.
  const ends = data?.decisions.length ? Math.min(...data.decisions.map((decision) => Date.parse(decision.expiresAt))) : undefined;
  useEffect(() => {
    if (ends === undefined || !Number.isFinite(ends)) return;
    const timer = setTimeout(refresh, Math.min(Math.max(ends - Date.now(), 0) + 1_000, MAX_TIMER_MS));
    return () => clearTimeout(timer);
  }, [ends, refresh]);
  return { approvals: data, refresh };
}
