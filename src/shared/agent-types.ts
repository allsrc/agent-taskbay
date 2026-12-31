import type { ConnectionView } from "./connection-interface";
import type { ExtendedCardView } from "./extended-card";

/** One agent in the answer of `GET /api/agents`. */
export interface CatalogEntry {
  id: string;
  cardUrl: string;
  source: "env" | "managed";
  /** The administrator's own name for this agent; `name` is what its card advertises. */
  nickname?: string;
  /** Whether an administrator marked the agent as sending earlier chunks again on a reopened stream. */
  streamReplaysChunks?: boolean;
  name?: string;
  description?: string;
  skills?: Array<{ id: string; name: string; description: string; tags: string[] }>;
  card?: unknown;
  extendedCard?: ExtendedCardView;
  error?: string;
  trust?: string;
  /** Extensions the card requires: which ones Taskbay cannot honor, and whether an administrator allowed sending anyway. */
  connection?: ConnectionView;
  extensions?: { required: string[]; unsupportedRequired: string[]; override: boolean };
  /** Whether the signed-in person may send to it, or to at least one of its skills. */
  canOperate?: boolean;
  /**
   * The skills a new message from this person must name one of. Null when they may operate the whole agent, so none is needed. A person can read
   * more skills than these.
   */
  operableSkills?: string[] | null;
  /** When the card was last asked for; null before the first check. */
  checkedAt?: string | null;
  /** When it last answered with a card; null when it never did. */
  reachedAt?: string | null;
  /** Whether the last check succeeded; null before the first one. */
  reachable?: boolean | null;
  /** A check is running now. */
  checking?: boolean;
}
