import type { InboxBlock, InboxItem, InboxKind, InboxView } from "@/shared/inbox-types";

export interface InboxFilters { view: InboxView; kind: InboxKind | ""; risk: "" | "low" | "medium" | "high" }

export function inboxQuery(filters: InboxFilters, limit: number, cursor?: string) {
  const params = new URLSearchParams({ view: filters.view, limit: String(limit) });
  if (filters.kind) params.set("kind", filters.kind);
  if (filters.risk) params.set("risk", filters.risk);
  if (cursor) params.set("cursor", cursor);
  return params.toString();
}

/** Where an item opens beside the Home list. An approval has this one address; a task keeps its place in the list instead of opening in Work. */
export const inboxHref = (item: Pick<InboxItem, "kind" | "id">) => (item.kind === "approval" ? `/approvals/${item.id}` : `/inbox/tasks/${item.id}`);

const BLOCK_NOTE: Record<InboxBlock, string> = {
  read_only: "You can only read this", barred: "Someone else must decide", assigned: "Someone else must decide",
  approval_open: "An approval must be decided first", approval_unanswered: "Someone else must answer", approval_unknown: "The agent's last answer was lost",
};
/** Why an item that waits for a person is listed but not counted as needing you. */
export const blockNote = ({ blocked, readAgain }: Pick<InboxItem, "blocked" | "readAgain">) =>
  blocked && (blocked === "approval_unknown" && !readAgain ? `${BLOCK_NOTE[blocked]}. Ask someone else to reply` : BLOCK_NOTE[blocked]);
/** What an item needs from this person when its kind and status do not say it. */
export const askNote = ({ needsYou, status }: Pick<InboxItem, "needsYou" | "status">) => (needsYou && status === "changes_requested" ? "Needs a new version" : undefined);
