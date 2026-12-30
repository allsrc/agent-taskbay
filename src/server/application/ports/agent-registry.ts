import type { JsonValue } from "../../domain/persistence-model";
import type { Actor } from "./actor";

export interface RegisteredAgent {
  id: string;
  cardUrl: string;
  source: "env" | "managed";
  /** The administrator's own name for this agent; shown instead of the card name. */
  nickname?: string;
  /** True when an administrator allows sending although the card requires an unsupported extension. */
  extensionOverride?: boolean;
  /** True when the agent sends earlier chunks again on a reopened stream. */
  streamReplaysChunks?: boolean;
}

export interface AgentDiscoverySnapshot {
  signatureStatus?: string;
  resolvedCardUrl: string | null;
  rawCardJson: JsonValue;
  normalizedCardJson: JsonValue;
  complianceJson: JsonValue;
  digest: string;
  displayName: string | null;
  description: string | null;
  protocolSnapshotVersion: string | null;
}

/** The catalog as one actor sees it. Only administrators and Taskbay itself may add or remove an agent. */
export interface AgentRegistry {
  list(): Promise<RegisteredAgent[]>;
  get(id: string): Promise<RegisteredAgent | undefined>;
  add(cardUrl: string, nickname?: string | null): Promise<RegisteredAgent>;
  remove(id: string): Promise<boolean>;
  recordDiscovery(id: string, snapshot: AgentDiscoverySnapshot): Promise<void>;
}

export interface AgentDirectory { as(actor: Actor): AgentRegistry }
