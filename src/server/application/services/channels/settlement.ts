import type { ChannelRecord, DeliveryRecord, ProblemCode } from "../../../domain/channel-model";
import type { Sent, Settlement } from "../../ports/channels";

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;
/** So many rounds without an answer, about ten minutes, and administrators hear of it. */
export const SILENT_ROUNDS = 8;
/** When a channel that is broken is checked again: soon, if a check shows the fault. Otherwise a check says that all is well, and the next message would only be refused again. */
export const REPAIR_MS = { shown: 5 * MINUTE, hidden: HOUR } as const;

const later = (now: Date, ms: number) => new Date(now.getTime() + ms);
/** 5 seconds, doubling each time. */
const doubling = (time: number, most: number) => Math.min(most, 5 * SECOND * 2 ** Math.min(time - 1, 20));

/** One more round in which the platform gave no answer: when it is asked next, and whether that has gone on for so long that people should know. */
export function silent(channel: Pick<ChannelRecord, "failures" | "problem">, now: Date): { failures: number; checkAt: Date; problem?: "no_answer" } {
  const failures = channel.failures + 1;
  return { failures, checkAt: later(now, doubling(failures, 5 * MINUTE)), ...(failures >= SILENT_ROUNDS && channel.problem !== "no_answer" ? { problem: "no_answer" as const } : {}) };
}

export interface Attempt {
  /** As it was claimed. */
  delivery: DeliveryRecord;
  /** As the job read them. */
  channel: Pick<ChannelRecord, "version" | "state" | "failures" | "problem">; linkProblem: ProblemCode | null;
  /** The mark of what the message shows if the call worked. */
  mark?: string;
  /** The fault is ours, or this process is stopping. That says nothing about the platform. */
  ours?: boolean;
}
export interface Outcome {
  settlement: Settlement;
  /** What people hear, once the settlement is written. `person`: that they cannot be reached. `broken` and `restored`: the administrators, about the channel. */
  tell?: "person" | "broken" | "restored";
}

/** What the answer of a platform means for the message, the link and the channel. */
export function settlementOf(result: Sent, { delivery, channel, linkProblem, mark, ours }: Attempt, now: Date, random: () => number = Math.random): Outcome {
  const { version } = channel, out = delivery.messages[0];
  /** It stays until the message is sent: after a second time nobody tries again. */
  const unclear = delivery.errorCode === "unclear";
  const retryIn = (most: number) => doubling(Math.max(1, delivery.attempts), most) * (1 + 0.2 * random());
  switch (result.kind) {
    case "sent":
      return { settlement: { row: { status: "sent", shown: mark, message: result.message ?? out },
        ...(channel.failures || channel.problem ? { channel: { version, failures: 0, problem: null } } : {}), ...(linkProblem ? { account: { problem: null } } : {}) },
      ...(channel.problem ? { tell: "restored" } : {}) };
    case "later": {
      const until = later(now, Math.min(Math.max(result.afterMs, SECOND), HOUR)), row = { status: "pending", countAttempt: false, message: out, errorCode: unclear ? "unclear" : null } as const;
      // Only this code waits: somebody else's message has nothing to do with it.
      return { settlement: delivery.kind === "code" ? { row: { ...row, availableAt: until } } : { row, channel: { version, [out ? "updateAfter" : "postAfter"]: until } } };
    }
    case "retry": {
      const maybe = !out && result.mayHaveArrived, next = later(now, retryIn(out ? HOUR : 5 * MINUTE)), round = silent(channel, now);
      return { settlement: {
        row: maybe && unclear ? { status: "failed", errorCode: result.code === "internal" ? "internal" : "unclear" }
          : next > delivery.giveUpAt ? { status: "failed", errorCode: "gave_up", message: out }
            : { status: "pending", availableAt: next, message: out, errorCode: !out && (maybe || unclear) ? "unclear" : result.code },
        // Nothing more is sent until the platform has answered a check.
        ...(ours ? {} : { channel: { version, state: { from: ["on"], to: "waiting" }, ...round } }) }, ...(!ours && round.problem ? { tell: "broken" } : {}) };
    }
    case "unreachable":
      return { settlement: { row: { status: "failed", errorCode: result.code }, account: { problem: result.code } },
        // While a link waits for its code, the page says it.
        ...(linkProblem === null && delivery.kind !== "code" ? { tell: "person" } : {}) };
    case "moved": {
      const before = delivery.errorCode === "person_gone" || unclear;
      return { settlement: { row: before && delivery.attempts >= 3 ? { status: "failed", errorCode: "person_gone" } : { status: "pending", errorCode: unclear ? "unclear" : "person_gone" }, account: { address: null } } };
    }
    case "broken": {
      // While a channel is being turned off nothing else notes this, and no check comes to its help.
      const closing = channel.state === "closing";
      return { settlement: { row: { status: "pending", message: out, countAttempt: closing, errorCode: unclear ? "unclear" : result.code, ...(closing ? { availableAt: later(now, retryIn(HOUR)) } : {}) },
        channel: { version, state: { from: ["on", "waiting"], to: "broken" }, problem: result.code, checkAt: later(now, result.checkShows ? REPAIR_MS.shown : REPAIR_MS.hidden) } },
      ...(channel.problem === result.code ? {} : { tell: "broken" }) };
    }
    case "refused":
      // A card that cannot be changed is left alone until what it should show changes again.
      return { settlement: { row: out ? { status: "sent", shown: mark, message: out, errorCode: result.code } : { status: "failed", errorCode: result.code } } };
  }
}

const WEIGHT: Readonly<Record<Sent["kind"], number>> = { broken: 6, later: 5, retry: 4, unreachable: 3, moved: 2, sent: 1, refused: 0 };
/** One answer for all copies of a card. If one of them has to be tried again they all are: showing the same twice does no harm. One that is gone does not matter beside one that was changed. */
export const together = (results: readonly Sent[]): Sent => results.reduce((all, next) => WEIGHT[next.kind] > WEIGHT[all.kind] ? next : all);
