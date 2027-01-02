/** The part a person had in the work under review. */
export type BarReason = "requester" | "author" | "starter" | "sender";
export interface Contributor { userId: string; started: boolean;
  /** Only with `started`: nobody is known for certain to have started the work, and this person may have. */
  likely?: true }

/** `authorUserId` is the person who wrote the version under review; null when the agent did. */
export function involvement(userId: string, request: { requesterUserId: string | null; authorUserId: string | null }, contributors: readonly Contributor[]): BarReason | null {
  if (request.requesterUserId === userId) return "requester";
  if (request.authorUserId === userId) return "author";
  const own = contributors.find((candidate) => candidate.userId === userId);
  return own ? own.started ? "starter" : "sender" : null;
}

/** Why that part keeps them from deciding. It never keeps anyone from rejecting: that authorizes nothing. */
export function barReason(part: BarReason | null, rule: { selfReview: boolean; separationOfDuties: boolean }): BarReason | null {
  if (!rule.selfReview) return part;
  return part === "requester" && rule.separationOfDuties ? part : null;
}
