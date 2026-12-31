import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogEntry } from "@/shared/agent-types";
import { advertisedName, agentLabel, agentOptionLabel, type CatalogAgent } from "./agent-store";

const agent = (extra: Partial<CatalogAgent>): CatalogAgent => ({ id: "a", cardUrl: "https://x.test/card", source: "managed", ...extra });

describe("advertisedName", () => {
  it("returns the card name only when a nickname hides it", () => {
    expect(advertisedName(agent({ nickname: "Support (ADK)", cardName: "Support" }))).toBe("Support");
    expect(advertisedName(agent({ cardName: "Support" }))).toBeUndefined();
    expect(advertisedName(agent({ nickname: "Support", cardName: "Support" }))).toBeUndefined();
    expect(advertisedName(agent({ nickname: "Support (ADK)" }))).toBeUndefined();
    expect(advertisedName(undefined)).toBeUndefined();
  });
});

describe("agentOptionLabel", () => {
  it("puts the card name in brackets after a nickname", () => {
    expect(agentOptionLabel(agent({ nickname: "Support (ADK)", cardName: "Support", view: { name: "Support (ADK)" } as CatalogAgent["view"] }), "x")).toBe("Support (ADK) (Support)");
    expect(agentOptionLabel(agent({ cardName: "Support", view: { name: "Support" } as CatalogAgent["view"] }), "x")).toBe("Support");
    expect(agentOptionLabel(agent({}), "fallback")).toBe("fallback");
  });
});

describe("agentLabel", () => {
  it("names an agent before it gave a card", () => {
    expect(agentLabel(agent({}))).toBe("x.test");
    expect(agentLabel(agent({ nickname: "Support" }))).toBe("Support");
  });
});

describe("reading the list", () => {
  const entry = (extra: Partial<CatalogEntry> = {}): CatalogEntry => ({ id: "a", cardUrl: "https://x.test/card", source: "managed", card: { name: "Support" }, checking: false, ...extra });
  let answer: () => Promise<Response>;
  let focus: () => void;
  const reads = () => vi.mocked(fetch).mock.calls.length;
  const store = async () => { vi.resetModules(); return (await import("./agent-store")).useAgentStore; };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(() => answer()));
    vi.stubGlobal("window", { addEventListener: (_name: string, listener: () => void) => { focus = listener; }, dispatchEvent: vi.fn() });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("reads again while an agent is being checked, long enough for its 10 seconds, and then waits for the window", async () => {
    answer = async () => Response.json({ agents: [entry({ checking: true })] });
    const agents = await store();
    await agents.getState().refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads()).toBe(4);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(5);
    answer = async () => Response.json({ agents: [entry()] });
    focus();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reads()).toBe(6);
  });

  it("keeps the same objects for the same answer, and what an administrator set", async () => {
    answer = async () => Response.json({ agents: [entry({ nickname: "Mine", streamReplaysChunks: true, canOperate: true })] });
    const agents = await store();
    await agents.getState().refresh();
    const [first] = agents.getState().agents;
    expect(first).toMatchObject({ streamReplaysChunks: true, canOperate: true, cardName: "Support", view: { name: "Mine" } });
    await agents.getState().refresh();
    expect(agents.getState().agents[0]).toBe(first);
  });

  it("is loading only once: later reads leave the screens alone, also when they fail", async () => {
    answer = async () => Response.json({ error: { message: "Down." } }, { status: 500 });
    const agents = await store();
    await agents.getState().refresh();
    expect(agents.getState()).toMatchObject({ status: "error", error: "Down.", agents: [] });
    answer = async () => Response.json({ agents: [entry()] });
    await agents.getState().refresh();
    const seen: string[] = [];
    agents.subscribe(({ status }) => seen.push(status));
    answer = async () => Response.json({ error: { message: "Down." } }, { status: 500 });
    await agents.getState().refresh();
    expect(agents.getState()).toMatchObject({ status: "ready", error: "Down.", agents: [{ id: "a" }] });
    expect(new Set(seen)).toEqual(new Set(["ready"]));
  });

  it("reads once more for a change made during a read", async () => {
    let finish!: () => void;
    const agents = await store();
    answer = () => new Promise((resolve) => { finish = () => resolve(Response.json({ agents: [entry()] })); });
    const first = agents.getState().refresh();
    answer = async () => Response.json({ agents: [entry({ nickname: "Changed" })] });
    const later = Promise.all([agents.getState().refresh(), agents.getState().refresh()]);
    expect(reads()).toBe(1);
    finish();
    await first; await later;
    expect(reads()).toBe(2);
    expect(agents.getState().agents[0].nickname).toBe("Changed");
  });
});
