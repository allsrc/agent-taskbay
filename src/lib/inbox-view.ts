import type { InboxItem, InboxKind, InboxView } from "@/shared/inbox-types";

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

/** Whether an item waits for the signed-in person. An approval that someone else must decide is listed, but not theirs to settle. */
export const waitsForYou = (item: Pick<InboxItem, "barred">) => !item.barred;
