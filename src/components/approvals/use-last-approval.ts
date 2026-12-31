import { needsYou } from "@/shared/task-view";
import { isOpen } from "@/lib/approvals";
import { useServerResource } from "@/lib/use-server-resource";
import type { DecisionDetail, DecisionRequestView, DecisionStatus, ExecutionStatus } from "@/shared/decision-types";

/** The newest approval of a waiting task, once it is closed. */
export interface LastApproval { id: string; title: string; status: DecisionStatus; /** How far the text of a given approval got. */ delivery?: ExecutionStatus }

/** The text of a given approval has not reached the agent, but it will without anyone doing something. */
export const isOnItsWay = (last: LastApproval | null | undefined) => last?.status === "approved" && (last.delivery === "pending" || last.delivery === "dispatching");

/**
 * What became of the newest approval of a task that waits for a person: whether it was given, and then how far its text got.
 * Undefined while that is not known yet, null when there is none or it can still be decided. `requests` are all approvals of the task.
 */
export function useLastApproval(state: string | undefined, { data, error }: { data?: { decisions: DecisionRequestView[] }; error?: string }): LastApproval | null | undefined {
  // The newest comes first. An older one was followed by another question. A request that was sent back was not given either.
  const newest = state !== undefined && needsYou(state) ? data?.decisions[0] : undefined;
  const approved = newest?.status === "approved" ? newest.id : null;
  const detail = useServerResource<DecisionDetail>(approved && `/api/decisions/${encodeURIComponent(approved)}`);
  if (!newest) return data || error ? null : undefined;
  if (isOpen(newest.status) && newest.status !== "changes_requested") return null;
  const last = { id: newest.id, title: newest.title, status: newest.status };
  if (!approved) return last;
  if (!detail.data) return detail.error ? null : undefined;
  return { ...last, delivery: detail.data.executions[0]?.status };
}
