import { describe, expect, it } from "vitest";
import { InboxQueryService, decodeCursor, encodeCursor, parseInboxRequest, type InboxStanding } from "./inbox-query";
import type { InboxQuery, InboxRow } from "../ports/inbox";

const id = (n: number) => `00000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Partial<InboxRow> = {}): InboxRow => ({ kind: "task", id: id(n), taskId: id(n), agentId: id(99), skillId: null, status: "TASK_STATE_WORKING",
  title: null, remoteTaskId: null, risk: null, assigneeMembershipId: null, dueAt: null, expiresAt: null, escalationLevel: 0, updatedAt: new Date(2026, 9, 5, 12, 0, 60 - n), ...over });

describe("inbox request parsing", () => {
  it("defaults, validates and rejects unknown values", () => {
    expect(parseInboxRequest({})).toMatchObject({ view: "all", limit: 30 });
    for (const bad of [{ view: "x" }, { kind: "x" }, { risk: "x" }, { agentId: "x" }, { limit: 101 }, { limit: 1.5 }, { updatedAfter: "x" }, { cursor: "x" }])
      expect(() => parseInboxRequest(bad)).toThrow();
  });
  it("round-trips a keyset cursor", () => {
    const original = row(1);
    expect(decodeCursor(encodeCursor(original))).toEqual({ updatedAt: original.updatedAt, id: original.id });
  });
});

describe("InboxQueryService", () => {
  const lookups = { agents: async () => ({ [id(99)]: "Agent" }), people: async () => ({}), standings: async () => new Map() };
  it("pages by fetching one extra row and shapes display fields", async () => {
    const seen: InboxQuery[] = [];
    const rows = [row(1), row(2, { kind: "approval", status: "pending", title: "Send it", risk: "high" }), row(3)];
    const service = new InboxQueryService({ page: async (query) => { seen.push(query); return rows.slice(0, query.limit); } }, lookups, { now: () => new Date("2026-10-05T12:00:00Z") });
    const page = await service.page({ organizationId: id(50), membershipId: id(51) }, { limit: 2 });
    expect(seen[0].limit).toBe(3);
    expect(page.items.map((item) => item.id)).toEqual([id(1), id(2)]);
    expect(page.items[0]).toMatchObject({ title: "Task 00000000", agentName: "Agent", open: true });
    expect(page.items[1]).toMatchObject({ kind: "approval", open: true, risk: "high" });
    expect(decodeCursor(page.next!).id).toBe(id(2));
  });
  it("names a task by its stored title, else by the start of the agent's own ID, never by the agent", async () => {
    const rows = [row(1, { title: "  Clean up  ", remoteTaskId: "remote-1" }), row(2, { remoteTaskId: "7f3a9c21-5b1e-4d0a" }), row(3, { title: " ", remoteTaskId: "abc" }), row(4, { kind: "approval", status: "pending" })];
    const page = await new InboxQueryService({ page: async () => rows }, lookups, { now: () => new Date() }).page({ organizationId: id(50), membershipId: id(51) }, {});
    expect(page.items.map((item) => item.title)).toEqual(["Clean up", "Task 7f3a9c21", "Task abc", "Approval request"]);
  });
  it("asks once what keeps the caller from settling the rows that wait for a person, and about nothing else", async () => {
    const asked: string[][] = [];
    const now = new Date("2026-10-05T12:00:00Z");
    const approval = (n: number, status: string, hours = 1) => row(n, { kind: "approval", status, expiresAt: new Date(now.getTime() + hours * 3_600_000) });
    const rows = [row(1), approval(2, "pending"), approval(3, "changes_requested"), approval(4, "approved"), approval(5, "pending", -1),
      row(6, { status: "TASK_STATE_INPUT_REQUIRED" }), row(7, { status: "TASK_STATE_AUTH_REQUIRED" }), row(8, { status: "TASK_STATE_COMPLETED" }), approval(9, "pending")];
    const standings = new Map<string, InboxStanding>([[id(2), { blocked: "barred", barred: "starter" }], [id(3), { blocked: null, barred: null }], [id(6), { blocked: "read_only" }], [id(7), { blocked: null }]]);
    const service = new InboxQueryService({ page: async () => rows }, { ...lookups, standings: async (waiting) => { asked.push(waiting.map((item) => item.id)); return standings; } }, { now: () => now });
    const page = await service.page({ organizationId: id(50), membershipId: id(51) }, { limit: 8 });
    expect(asked).toEqual([[id(2), id(3), id(6), id(7)]]);
    expect(page.items.map((item) => [item.needsYou, item.blocked, item.barred])).toEqual([[false, undefined, undefined], [false, "barred", "starter"], [true, undefined, null], [false, undefined, null],
      [false, undefined, null], [false, "read_only", undefined], [true, undefined, undefined], [false, undefined, undefined]]);
    // Nothing on the page waits for a person, so nothing is asked.
    await new InboxQueryService({ page: async () => [row(1)] }, { ...lookups, standings: async () => { throw new Error("asked"); } }, { now: () => now }).page({ organizationId: id(50), membershipId: id(51) }, {});
  });
  it("has no next cursor on the last page", async () => {
    const service = new InboxQueryService({ page: async () => [row(1)] }, lookups, { now: () => new Date() });
    expect((await service.page({ organizationId: id(50), membershipId: id(51) }, {})).next).toBeNull();
  });
});
