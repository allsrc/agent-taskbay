import { describe, expect, it } from "vitest";
import type { ChannelRecord, DeliveryRecord } from "../../../domain/channel-model";
import type { Failed, Sent } from "../../ports/channels";
import { settlementOf, silent, together, type Attempt } from "./settlement";

const NOW = new Date("2027-01-02T12:00:00Z"), REF = { conversation: "D", message: "1" };
const seconds = (count: number) => new Date(NOW.getTime() + count * 1000);
const row = (over: Partial<DeliveryRecord> = {}): DeliveryRecord => ({ id: "d", organizationId: "o", channelId: "c", accountId: "a", kind: "card", notificationId: null, requestId: "r", revision: 1, clickKey: "k", status: "sending", priority: 1, wanted: 1, shown: null,
  messages: [], reply: null, availableAt: NOW, giveUpAt: seconds(86_400), attempts: 1, errorCode: null, sentAt: null, createdAt: NOW, updatedAt: NOW, ...over });
const channel = (over: Partial<ChannelRecord> = {}) => ({ version: 3, state: "on" as const, failures: 0, problem: null, ...over });
const settle = (result: Sent, over: Partial<DeliveryRecord> = {}, more: Partial<Attempt> = {}) => settlementOf(result, { delivery: row(over), channel: channel(), linkProblem: null, mark: "mark", ...more }, NOW, () => 0);
const OUT = { messages: [REF] };
const lost: Failed = { kind: "retry", code: "no_answer", mayHaveArrived: true }, away: Failed = { kind: "retry", code: "not_connected", mayHaveArrived: false };

describe("what an answer of a platform means", () => {
  it("keeps what was sent, and clears a fault that is over", () => {
    expect(settle({ kind: "sent", message: REF })).toEqual({ settlement: { row: { status: "sent", shown: "mark", message: REF } } });
    expect(settle({ kind: "sent", message: null }, {}, { channel: channel({ failures: 2 }), linkProblem: "person_gone" })).toEqual({ settlement: { row: { status: "sent", shown: "mark" }, channel: { version: 3, failures: 0, problem: null }, account: { problem: null } } });
    expect(settle({ kind: "sent", message: REF }, OUT, { channel: channel({ problem: "login_refused" }) }).tell).toBe("restored");
  });
  it("waits as long as the platform asks, and an hour at most: the whole channel, and for a code only this row", () => {
    expect(settle({ kind: "later", afterMs: 7000 })).toEqual({ settlement: { row: { status: "pending", countAttempt: false, errorCode: null }, channel: { version: 3, postAfter: seconds(7) } } });
    expect(settle({ kind: "later", afterMs: 9e9 }, OUT).settlement.channel).toEqual({ version: 3, updateAfter: seconds(3600) });
    expect(settle({ kind: "later", afterMs: 7000 }, { kind: "code" })).toEqual({ settlement: { row: { status: "pending", countAttempt: false, errorCode: null, availableAt: seconds(7) } } });
    expect(settle({ kind: "later", afterMs: 7000 }, { errorCode: "unclear" }).settlement.row.errorCode).toBe("unclear");
    expect(settle({ kind: "later", afterMs: 7000 }, { errorCode: "quiet_hours" }).settlement.row.errorCode, "the night is over").toBeNull();
  });
  it("tries again after 5 seconds, doubling to 5 minutes, and for a change to an hour", () => {
    const wait = (attempts: number, over: Partial<DeliveryRecord> = {}) => (settle(away, { attempts, ...over }).settlement.row.availableAt!.getTime() - NOW.getTime()) / 1000;
    expect([1, 2, 3, 7, 50].map((attempts) => wait(attempts))).toEqual([5, 10, 20, 300, 300]);
    expect([1, 7, 50].map((attempts) => wait(attempts, OUT))).toEqual([5, 320, 3600]);
    expect(settlementOf(away, { delivery: row(), channel: channel(), linkProblem: null }, NOW, () => 1).settlement.row.availableAt, "not all at the same moment").toEqual(seconds(6));
  });
  it("stops the channel at the first message without an answer, and gives up a new one that may have arrived twice", () => {
    expect(settle(lost)).toEqual({ settlement: { row: { status: "pending", availableAt: seconds(5), errorCode: "unclear" }, channel: { version: 3, state: { from: ["on"], to: "waiting" }, failures: 1, checkAt: seconds(5) } } });
    expect(settle(lost, { errorCode: "unclear", attempts: 2 }).settlement.row).toEqual({ status: "failed", errorCode: "unclear" });
    expect(settle(away, { errorCode: "unclear" }).settlement.row, "it did not arrive this time").toMatchObject({ status: "pending", errorCode: "unclear" });
    expect(settle(away).settlement.row).toMatchObject({ status: "pending", errorCode: "not_connected" });
    expect(settle(lost, { ...OUT, errorCode: "unclear" }).settlement.row, "showing the same twice does no harm").toMatchObject({ status: "pending", errorCode: "no_answer" });
  });
  it("gives up when the time is over", () => {
    expect(settle(away, { giveUpAt: seconds(4) }).settlement.row).toEqual({ status: "failed", errorCode: "gave_up" });
    expect(settle(lost, { ...OUT, giveUpAt: seconds(4) }).settlement.row).toEqual({ status: "failed", errorCode: "gave_up", message: REF });
  });
  it("leaves the channel alone for a fault of our own", () => {
    expect(settle({ kind: "retry", code: "internal", mayHaveArrived: true }, { errorCode: "unclear" }, { ours: true })).toEqual({ settlement: { row: { status: "failed", errorCode: "internal" } } });
    expect(settle(lost, {}, { ours: true, channel: channel({ failures: 7 }) })).toEqual({ settlement: { row: { status: "pending", availableAt: seconds(5), errorCode: "unclear" } } });
  });
  it("tells a person once that they cannot be reached, and nobody about a link that waits for its code", () => {
    expect(settle({ kind: "unreachable", code: "person_gone" })).toEqual({ settlement: { row: { status: "failed", errorCode: "person_gone" }, account: { problem: "person_gone" } }, tell: "person" });
    expect(settle({ kind: "unreachable", code: "person_gone" }, {}, { linkProblem: "person_gone" }).tell).toBeUndefined();
    expect(settle({ kind: "unreachable", code: "nobody_found" }, { kind: "code" })).toEqual({ settlement: { row: { status: "failed", errorCode: "nobody_found" }, account: { problem: "nobody_found" } } });
  });
  it("forgets an address whose conversation is gone, and gives up the third time", () => {
    expect(settle({ kind: "moved" })).toEqual({ settlement: { row: { status: "pending", errorCode: "person_gone" }, account: { address: null } } });
    expect(settle({ kind: "moved" }, { attempts: 2, errorCode: "person_gone" }).settlement.row.status).toBe("pending");
    expect(settle({ kind: "moved" }, { attempts: 3, errorCode: "person_gone" }).settlement.row).toEqual({ status: "failed", errorCode: "person_gone" });
    expect(settle({ kind: "moved" }, { attempts: 5, errorCode: "not_connected" }).settlement.row.status, "the first time it is gone").toBe("pending");
    expect(settle({ kind: "moved" }, { errorCode: "unclear" }).settlement.row.errorCode).toBe("unclear");
  });
  it("stops a channel that only a repair helps, without using the message up, and tells administrators once", () => {
    const refused: Failed = { kind: "broken", code: "login_refused", checkShows: true };
    expect(settle(refused)).toEqual({ settlement: { row: { status: "pending", countAttempt: false, errorCode: "login_refused" }, channel: { version: 3, state: { from: ["on", "waiting"], to: "broken" }, problem: "login_refused", checkAt: seconds(300) } }, tell: "broken" });
    expect(settle({ ...refused, code: "posting_forbidden", checkShows: false }).settlement.channel?.checkAt, "a check would say that all is well").toEqual(seconds(3600));
    expect(settle(refused, {}, { channel: channel({ problem: "login_refused" }) }).tell).toBeUndefined();
    expect(settle(refused, { ...OUT, attempts: 3 }, { channel: channel({ state: "closing" }) }).settlement.row, "no check helps a channel that is being turned off").toMatchObject({ countAttempt: true, availableAt: seconds(20) });
  });
  it("gives up one message that is refused, and leaves a card alone that cannot be changed", () => {
    expect(settle({ kind: "refused", code: "message_refused" })).toEqual({ settlement: { row: { status: "failed", errorCode: "message_refused" } } });
    expect(settle({ kind: "refused", code: "message_gone" }, OUT)).toEqual({ settlement: { row: { status: "sent", shown: "mark", message: REF, errorCode: "message_gone" } } });
  });
  it("speaks up after eight rounds, about ten minutes, and only once", () => {
    let waited = 0;
    for (let failures = 0; failures < 7; failures++) { const round = silent({ failures, problem: null }, NOW); expect([round.failures, round.problem]).toEqual([failures + 1, undefined]); waited += round.checkAt.getTime() - NOW.getTime(); }
    expect(waited / 60_000).toBeCloseTo(10.25, 1);
    expect(silent({ failures: 7, problem: null }, NOW)).toEqual({ failures: 8, problem: "no_answer", checkAt: seconds(300) });
    expect(silent({ failures: 8, problem: "no_answer" }, NOW).problem).toBeUndefined();
    // Every check is fine, and messages get no answer.
    expect(settle(lost, {}, { channel: channel({ failures: 7 }) })).toMatchObject({ tell: "broken", settlement: { channel: { failures: 8, problem: "no_answer" } } });
  });
  it("gives one answer for all copies of a card", () => {
    const sent: Sent = { kind: "sent", message: REF }, gone: Sent = { kind: "refused", code: "message_gone" };
    expect([together([gone, sent]), together([sent, lost]), together([lost, { kind: "later", afterMs: 1 }]), together([gone, gone])]).toEqual([sent, lost, { kind: "later", afterMs: 1 }, gone]);
  });
});
