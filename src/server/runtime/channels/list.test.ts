import { describe, expect, it, vi } from "vitest";
import type { ChannelRecord } from "../../domain/channel-model";
import { ChannelList } from "./list";

const channel = (id: string, kind: ChannelRecord["kind"], version = 1) => ({ id, kind, version }) as ChannelRecord;

describe("the list of channels of a process", () => {
  let now = 0;
  const start = (...answers: Array<ChannelRecord[] | Error>) => {
    now = 0;
    const read = vi.fn(async () => { const answer = answers.length > 1 ? answers.shift()! : answers[0]!; if (answer instanceof Error) throw answer; return answer; });
    return { read, list: new ChannelList(read, () => now) };
  };

  it("finds channels by ID and by kind with one read in ten seconds, however many ask", async () => {
    const { read, list } = start([channel("a", "slack"), channel("b", "email"), channel("c", "slack")], [channel("a", "slack", 2)]);
    expect(await Promise.all([list.byId("a"), list.byId("unknown"), list.ofKind("slack"), list.ofKind("teams")])).toMatchObject([{ id: "a" }, undefined, [{ id: "a" }, { id: "c" }], []]);
    now = 9_999;
    for (let forged = 0; forged < 100; forged++) expect(await list.byId(`unknown-${forged}`)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    now = 10_000;
    expect(await Promise.all([list.byId("a"), list.byId("b")])).toMatchObject([{ version: 2 }, undefined]);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it("waits for a read that takes long instead of starting another", async () => {
    let answer!: (channels: ChannelRecord[]) => void;
    const read = vi.fn(() => new Promise<ChannelRecord[]>((resolve) => { answer = resolve; })), list = new ChannelList(read, () => now);
    now = 0;
    const first = list.byId("a"); now = 30_000; const second = list.byId("a"), third = list.reload();
    answer([channel("a", "slack")]);
    expect([await first, await second, await third]).toMatchObject([{ id: "a" }, { id: "a" }, true]);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("reads again for a wrong signature, once in ten seconds", async () => {
    const { read, list } = start([channel("a", "slack")], [channel("a", "slack", 2)]);
    await list.byId("a"); now = 1000;
    expect([await list.reload(), await list.reload(), (await list.byId("a"))?.version]).toEqual([true, false, 2]);
    expect(read).toHaveBeenCalledTimes(2);
    now = 11_000;
    expect(await list.reload()).toBe(true);
  });
  it("keeps the last list when a read fails, and has an error only without one", async () => {
    const { read, list } = start(new Error("no database"), [channel("a", "slack")], new Error("no database"));
    await expect(list.byId("a")).rejects.toThrow("no database"); await expect(list.ofKind("slack")).rejects.toThrow("no database");
    expect(read, "a database that is down is asked every ten seconds too").toHaveBeenCalledTimes(1);
    now = 10_000; expect(await list.byId("a")).toMatchObject({ id: "a" });
    now = 20_000; expect(await list.byId("a")).toMatchObject({ id: "a" });
    now = 30_000; expect(await list.byId("a")).toMatchObject({ id: "a" });
    expect(read).toHaveBeenCalledTimes(4);
  });
});
