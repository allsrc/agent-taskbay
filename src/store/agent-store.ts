"use client";

import { create } from "zustand";
import { apiFetch } from "@/lib/api-fetch";
import { viewAgentCard, type AgentView } from "@/shared/agent-card";
import type { CatalogEntry } from "@/shared/agent-types";

/** An agent of the list. `agentStatus` says whether it can be used, `canOperate` whether this person may send to it. */
export interface CatalogAgent extends Omit<CatalogEntry, "name" | "description" | "skills" | "card"> {
  /** The card's own name. When a nickname is set, that is `view.name`. */
  cardName?: string;
  /** The last card the agent gave, also while it is unreachable. Undefined until there is one. */
  view?: AgentView;
}

interface AgentStoreState {
  agents: CatalogAgent[];
  /** `loading` and `error` only until the first list arrived. After that the last list stays. */
  status: "idle" | "loading" | "ready" | "error";
  /** Why the last read failed. The agents shown may be old while it is set. */
  error?: string;
  /** Reads the list again. Resolves when a read that started after this call is done. */
  refresh: () => Promise<void>;
}

/** While the server is asking agents for their cards, read again a few times: together longer than the 10 seconds an agent has to answer. */
const RECHECK_MS = 3_000;
const RECHECKS = 4;

function catalogAgent({ card, nickname, ...entry }: CatalogEntry): CatalogAgent {
  const view = card ? viewAgentCard(card) : undefined;
  // Every screen names an agent by `view.name`, so the nickname replaces the card name there.
  return { ...entry, nickname: nickname || undefined, cardName: view?.name, view: view && nickname ? { ...view, name: nickname } : view };
}

/** The registered agents with their cards; shared by every screen that names an agent. */
export const useAgentStore = create<AgentStoreState>()((set, get) => {
  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  let last: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rechecks = 0;
  let listening = false;

  async function load() {
    clearTimeout(timer);
    if (get().status !== "ready") set({ status: "loading" });
    try {
      const { agents } = await apiFetch<{ agents: CatalogEntry[] }>("/api/agents");
      const received = JSON.stringify(agents);
      // The same answer keeps the same objects, so no screen renders again.
      set(received === last ? { status: "ready", error: undefined } : { agents: agents.map(catalogAgent), status: "ready", error: undefined });
      last = received;
      if (rechecks < RECHECKS && agents.some((agent) => agent.checking)) {
        rechecks++;
        timer = setTimeout(() => void read(), RECHECK_MS);
      }
    } catch (error) {
      set({ status: get().status === "ready" ? "ready" : "error", error: error instanceof Error ? error.message : "Could not load agents." });
    }
  }
  /** A read that is asked for during another one follows it: the first may have started before the change this one is for. */
  function read(): Promise<void> {
    if (current) return next ??= current.then(() => { next = undefined; return read(); });
    return current = load().finally(() => { current = undefined; });
  }
  function refresh() {
    rechecks = 0;
    if (!listening && typeof window !== "undefined") {
      listening = true;
      window.addEventListener("focus", () => void refresh());
    }
    return read();
  }
  return { agents: [], status: "idle", refresh };
});

/** `host:port` of a card URL, so agents with the same name can be told apart in a list. */
export const hostOf = (cardUrl: string) => { try { return new URL(cardUrl).host; } catch { return cardUrl; } };

/** The name to show for an agent, also before it gave a card. */
export const agentLabel = (agent: CatalogAgent) => agent.view?.name ?? agent.nickname ?? hostOf(agent.cardUrl);

export const agentName = (agents: CatalogAgent[], id: string, fallback = id) => {
  const agent = agents.find((item) => item.id === id);
  return agent?.nickname ?? agent?.view?.name ?? fallback;
};

/** The card's own name when a nickname hides it, else undefined. Show it beside the nickname so the advertised name stays visible. */
export const advertisedName = (agent: CatalogAgent | undefined) =>
  agent?.nickname && agent.cardName && agent.cardName !== agent.nickname ? agent.cardName : undefined;

/** A one-line label for pickers: the nickname with the card name in brackets, else the name. */
export const agentOptionLabel = (agent: CatalogAgent, fallback: string) => {
  const advertised = advertisedName(agent);
  return `${agent.view?.name ?? agent.nickname ?? fallback}${advertised ? ` (${advertised})` : ""}`;
};
