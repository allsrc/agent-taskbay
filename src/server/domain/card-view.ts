import { sharesText, type ShareAction } from "./channel-model";
import type { DecisionOutcome, DecisionRequestRecord, DecisionRisk, ExecutionStatus, ProposedAction } from "./decision-model";
import type { JsonValue } from "./persistence-model";

/** Why a press did not count. */
export type ClickRefusal = "late" | "outdated" | "already_decided" | "expired" | "not_allowed" | "console_only" | "not_linked" | "unknown_card" | "channel_off" | "failed";
/** A label in our words and a text. The adapter draws them apart, so a text can never look like a label. */
export type Block = readonly [label: string, text: string];
export interface CardFacts {
  /** The key and version of this card, for its whole life; `edition` is `wanted` of its row. */
  clickKey: string; revision: number; edition: number;
  /** The action of that revision. */
  request: DecisionRequestRecord; action: ProposedAction;
  agent: { name: string; shareAction: ShareAction };
  /** Why they may not decide, null if they may. No person: the link ended, or they may not read the agent. */
  person: { why: string | null } | null;
  decided: { outcome: DecisionOutcome; by: string } | null; delivery: ExecutionStatus | null;
  /** What happened to the same question before. Stage 3. */
  askedBefore: string | null;
  /** Names, as on the approval page. Who opened the request, and who wrote this version. Null: the agent. */
  requestedBy: string | null; writtenBy: string | null;
  channel: { takesPresses: boolean; heard: boolean };
  /** Why the last press did not count. */
  reply: ClickRefusal | null;
}
export interface CardView {
  clickKey: string; revision: number; edition: number; url: string;
  heading: string; agentName: string; title: string; expiresAt: Date | null;
  facts: readonly Block[]; note: string | null;
  /** The whole exact action, and with it the two buttons. There is no other way to draw a button. */
  decide: readonly [Block, ...Block[]] | null;
}

/**
 * Characters a person cannot see, that change the order or the look of others, or that have no look of their own: everything Unicode calls
 * "other" (controls, format characters, private use, what this release of Unicode does not know), every space but the plain one, what may be
 * ignored, and the rest that draws a blank by definition: a Braille pattern without dots, the place of an object, the blanks and the mirror
 * of hieroglyphs, a Khitan filler, a shorthand selector and a note without a head. Marks that join letters, as in Khmer, are normal text.
 */
const HIDDEN = /[^\P{C}\n]|\p{Zl}|\p{Zp}|(?! )\p{Zs}|\p{Default_Ignorable_Code_Point}|[\u2800\uFFFC\u{13440}-\u{13442}\u{16FE4}\u{1BC9D}\u{1D159}]/u;
/** Chat apps may fold these. A line that holds only spaces looks empty. */
const LAYOUT = / {2}|\n *\n *\n/;
const clear = (text: string) => !HIDDEN.test(text) && !LAYOUT.test(text);
/** One line for a place where nobody decides: hidden characters are named instead of drawn. */
const line = (text: string) => text.replace(/\n/g, " ").replace(new RegExp(HIDDEN, "gu"), (found) => `[U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
/** A number that JavaScript may have rounded: the agent could mean another one. */
const unsafe = (value: JsonValue): boolean => typeof value === "number" ? Number.isInteger(value) && !Number.isSafeInteger(value)
  : Array.isArray(value) ? value.some(unsafe) : value !== null && typeof value === "object" && Object.values(value).some(unsafe);

/** The whole action as text a person can check, or null when only Taskbay can show it. A new kind of action has no text until somebody writes it here. */
export function exactAction(action: ProposedAction): readonly [Block, ...Block[]] | null {
  if (action.kind !== "send_message") return null;
  const blocks: readonly [Block, ...Block[]] | null = !action.data ? [["Sent to the agent, exactly", action.text]] : unsafe(action.data) ? null
    : [["Sent to the agent, exactly", action.text], ["Data sent with it", JSON.stringify(action.data)]];
  return blocks?.every(([, text]) => clear(text)) ? blocks : null;
}

const RISK_TEXT: Record<DecisionRisk, string> = { low: "low", medium: "medium", high: "high", unstated: "not stated" };
const ELSEWHERE = "Decide this in Agent Taskbay.";
const NOT_SHOWN = "This cannot be shown in full here. Decide it in Agent Taskbay.";
/** What nobody may decide in a chat. Asked when a card is drawn, and again by `decide` under the request lock. */
export function chatRefusal({ request, action, agent }: Pick<CardFacts, "request" | "action" | "agent">): string | null {
  if (!sharesText(agent.shareAction)) return "Open Agent Taskbay to read the action and decide.";
  if (request.risk !== "low" && request.risk !== "medium" && !(request.risk === "unstated" && agent.shareAction === "unstated"))
    return request.risk === "high" ? "High risk: decide this in Agent Taskbay." : "Risk not stated: decide this in Agent Taskbay.";
  // Rejecting is always possible, whatever the stored policy says.
  if (!request.policy.allowedOutcomes.includes("approve")) return ELSEWHERE;
  return exactAction(action) && [request.title, agent.name].every((text) => clear(text) && !text.includes("\n")) && clear(request.summary) ? null : NOT_SHOWN;
}

const HEADING: Record<DecisionRequestRecord["status"], string> = { pending: "Approval needed", approved: "Approved", rejected: "Rejected", expired: "Expired", superseded: "No longer needed", changes_requested: "Sent back for changes" };
/** Only these need a sentence. For every other refusal the card, read again, already says why. */
const REPLY: Partial<Record<ClickRefusal, string>> = { late: "Taskbay could not record this in time. Nothing was decided. Please decide again.", failed: "Something went wrong and nothing was decided. Open Agent Taskbay." };

/** What one card says now. `shows` is the platform's word that a text fits and is shown unchanged; without it there are no buttons. */
export function cardView(facts: CardFacts, options: { shows(text: string): boolean; origin: string; now: Date }): CardView {
  const { request, person, agent } = facts;
  const base = { clickKey: facts.clickKey, revision: facts.revision, edition: facts.edition, url: `${options.origin}/approvals/${request.id}`, agentName: "", title: "", expiresAt: null, facts: [], decide: null };
  // Nothing about the request is left for somebody who may no longer read it.
  if (!person) return { ...base, heading: "Approval", note: "This is no longer shown here. Open Agent Taskbay." };
  const named = { ...base, agentName: line(agent.name), title: sharesText(agent.shareAction) ? line(request.title) : "" };
  const version = (number: number): Block => ["Version", String(number)];
  if (request.status !== "pending" || options.now >= request.expiresAt) return { ...named, facts: [...(facts.decided ? [["By", line(facts.decided.by)] as const] : []), version(request.currentRevision)],
    heading: request.status === "pending" ? HEADING.expired : facts.decided?.outcome === "edit" ? "Edited and approved" : HEADING[request.status],
    note: facts.delivery === "failed" || facts.delivery === "uncertain" ? "The agent may not have received this. Open Agent Taskbay." : null };
  if (facts.revision !== request.currentRevision) return { ...named, heading: "Replaced by a newer version", note: "Read the new version before you decide." };
  const open = { ...named, heading: facts.revision > 1 ? "Approval needed (revised)" : HEADING.pending, expiresAt: request.expiresAt,
    facts: [["Risk", RISK_TEXT[request.risk]] as const, ["Requested by", line(facts.requestedBy ?? "the agent")] as const,
      facts.revision > 1 && facts.writtenBy ? ["Version", `${facts.revision}, written by ${line(facts.writtenBy)}`] as const : version(facts.revision), ...(facts.askedBefore ? [["Asked before", line(facts.askedBefore)] as const] : [])] };
  const action = exactAction(facts.action);
  const exact: readonly [Block, ...Block[]] | null = action && request.summary ? [[request.requesterUserId ? "Written by the person who asks" : "Written by the agent", request.summary], ...action] : action;
  const why = person.why ?? (!facts.channel.takesPresses || !facts.channel.heard ? ELSEWHERE : null) ?? chatRefusal(facts)
    ?? (exact && [agent.name, request.title, ...exact.map(([, text]) => text)].every((text) => options.shows(text)) ? null : NOT_SHOWN);
  return { ...open, note: (facts.reply && REPLY[facts.reply]) ?? why, decide: why === null ? exact : null };
}
