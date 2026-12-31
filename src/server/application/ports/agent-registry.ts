import type { CatalogEntry } from "../../../shared/agent-types";
import type { AgentCardSnapshotRecord, JsonValue, OrganizationRecord } from "../../domain/persistence-model";
import type { Access } from "./access";
import type { Actor } from "./actor";
import type { AuditLog } from "./audit-log";
import type { AgentRepository } from "./persistence";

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

/** Stores what asking an agent for its card brought. */
export interface CheckOutcomes {
  /** A check that brought a card. The card is stored only when it differs from the newest stored one. */
  recordDiscovery(id: string, snapshot: AgentDiscoverySnapshot): Promise<void>;
  /** A check that failed. The stored card stays. */
  recordFailure(id: string): Promise<void>;
}

/** The registry as one actor sees it, so it records a check only of an agent they may see. Only administrators and Taskbay itself may add or remove an agent. */
export interface AgentRegistry extends CheckOutcomes {
  list(): Promise<RegisteredAgent[]>;
  get(id: string): Promise<RegisteredAgent | undefined>;
  /** What the agent list shows, from stored cards only. It never contacts an agent. */
  catalog(understoodExtensions: readonly string[]): Promise<CatalogEntry[]>;
  add(cardUrl: string, nickname?: string | null): Promise<RegisteredAgent>;
  remove(id: string): Promise<boolean>;
}

export interface AgentDirectory {
  as(actor: Actor): AgentRegistry;
  /**
   * For a check that several people share. What an agent answered is a fact of the organization, so it is stored even when the person who
   * started the check has lost access since. The caller makes sure that whoever starts one may see the agent.
   */
  outcomes(organizationId: string): CheckOutcomes;
}

/** The newest stored card of a kind, without the raw copy. */
export type StoredCard = Pick<AgentCardSnapshotRecord, "agentId" | "kind" | "normalizedCardJson" | "signatureStatus" | "fetchedAt">;
export interface AgentCardReader { latest(agentIds: readonly string[]): Promise<StoredCard[]> }

/** All ports share one transaction, for one actor and the organization they act in. */
export interface RegistryPorts {
  access: Access; organization: OrganizationRecord;
  agents: AgentRepository; cards: AgentCardReader; audit: AuditLog;
}
export interface RegistryUnitOfWork {
  run<T>(actor: Actor, work: (ports: RegistryPorts) => Promise<T>): Promise<T>;
  /** Without an actor, so only for facts about an agent that no person decides. */
  inOrganization<T>(organizationId: string, work: (ports: Pick<RegistryPorts, "organization" | "agents">) => Promise<T>): Promise<T>;
}
