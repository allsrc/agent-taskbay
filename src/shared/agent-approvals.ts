import type { ApprovalAudienceView, PersonalChannelKind, ShareAction } from "./channel-types";

/**
 * The approvals of one agent: who is told about a new one now, and how much of it may be shown in a chat. The people are at most `MAX_OUTSIDE`,
 * by name: with more of them nobody is reached outside Taskbay, so nobody is left out of the numbers.
 */
export interface AgentApprovalsView extends ApprovalAudienceView {
  /** The kinds of channel that reach people and that the operator opened. */
  kinds: PersonalChannelKind[];
  shareAction: ShareAction;
  /** Some people may review approvals about one skill and not the others. They hear of those too, and are not among `people`. */
  skillOnly: boolean;
  /** For administrators: the team that is told first, also one that is disabled by now, and the teams they can choose. */
  choice?: { team: { id: string; name: string; enabled: boolean } | null; teams: Array<{ id: string; name: string }> };
}
