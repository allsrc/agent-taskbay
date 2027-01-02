"use client";

import { findConversation, groupConversations } from "@/lib/conversations";
import { useTaskStore } from "@/store/task-store";

/** Only a successful server read can establish that a conversation is missing. */
export function useHasConversation(key: string | undefined): boolean | undefined {
  return useTaskStore((state) => {
    if (key === undefined) return false;
    const exists = Boolean(findConversation(groupConversations(Object.values(state.tasks)), key));
    return exists ? true : state.loaded ? false : undefined;
  });
}
