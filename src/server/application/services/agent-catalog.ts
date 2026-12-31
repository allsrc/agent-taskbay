import { createHash, randomUUID } from "node:crypto";
import { ExplainedError } from "../../domain/explained-error";

import type { AgentDiscoverySnapshot, RegisteredAgent, StoredCard } from "../ports/agent-registry";
import type { Access } from "../ports/access";
import type { Clock } from "../ports/clock";
import type { AgentRepository } from "../ports/persistence";
import { assertNicknameFree, normalizeNickname } from "../../domain/agent-label";
import type { AgentCardSnapshotRecord, AgentRecord } from "../../domain/persistence-model";
import type { CatalogEntry } from "../../../shared/agent-types";
import { buildConnectionView, cardInterfaces, type ConnectionView } from "../../../shared/connection-interface";
import { viewExtendedCard } from "../../../shared/extended-card";
import { cut, storable } from "../../../shared/storable";
import { advertisedExtensionUris, negotiateExtensions, requiredExtensionUris, unsupportedRequiredExtensionUris, type CardExtensions } from "../../../shared/extensions/negotiation";
import { SKILL_ROUTING_EXTENSION } from "../../../shared/extensions/uris";
import { filterCard } from "./access-policy";
import { canonicalJson } from "./event-identity";

/** Compatibility alias only. Durable primary keys are locally generated UUIDs. */
export function legacyAgentIdFromCardUrl(cardUrl: string): string {
  return createHash("sha256").update(cardUrl).digest("hex").slice(0, 16);
}

export function validateCardUrl(cardUrl: string): string {
  const trimmed = cardUrl.trim();
  if (!URL.canParse(trimmed)) throw new ExplainedError("Enter a valid absolute agent URL.");
  const url = new URL(trimmed);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new ExplainedError("Agent Card URL must be http(s).");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ExplainedError("Agent Card URL must not contain credentials, query strings or fragments.");
  }
  // The standard spelling: host in small letters, no default port, no "./". One agent registered in two spellings would have two sets of approvals.
  if (url.href.length > 1024) throw new ExplainedError("Agent Card URL exceeds 1024 characters.");
  return url.href;
}

/**
 * Which interface and extensions Taskbay uses with an agent, read from its card alone. A connection has no saved interface choice, and
 * asking for its credential here could request a token from an OAuth server.
 */
export function connectionOf(card: unknown, understood: readonly string[]): ConnectionView {
  const extensions = (card as CardExtensions | undefined) ?? {};
  // A card is stored without its empty fields, and an interface may leave out its version.
  const interfaces = (card as { supportedInterfaces?: unknown } | undefined)?.supportedInterfaces;
  const complete = Array.isArray(interfaces) ? interfaces.map((item) => item && typeof item === "object" ? { protocolVersion: "", ...item } : item) : [];
  return buildConnectionView(cardInterfaces({ supportedInterfaces: complete }), {}, {
    advertised: advertisedExtensionUris(extensions), negotiated: negotiateExtensions(extensions, understood),
    required: requiredExtensionUris(card), unsupportedRequired: unsupportedRequiredExtensionUris(card, understood),
  });
}

/** Which skills this person must choose from, the way a send is checked: only an agent that promises to stay within a skill gets a message for one. */
function operableSkills(access: Access, agentId: string, card: unknown): string[] | null {
  if (access.allows(agentId, "operate")) return null;
  if (!advertisedExtensionUris((card as CardExtensions | undefined) ?? {}).includes(SKILL_ROUTING_EXTENSION)) return [];
  const skills = (card as { skills?: unknown }).skills;
  return (Array.isArray(skills) ? skills : []).flatMap((skill: { id?: unknown } | null) => (typeof skill?.id === "string" && access.allows(agentId, "operate", skill.id) ? [skill.id] : []));
}

/** One agent of the list as this person may see it, from what is stored. */
export function catalogEntry(agent: RegisteredAgent, health: Pick<AgentRecord, "lastDiscoveryAt" | "lastHealthyAt">, stored: { card?: StoredCard; extended?: StoredCard },
  access: Access, understood: readonly string[]): CatalogEntry {
  const { lastDiscoveryAt, lastHealthyAt } = health;
  const reachable = lastDiscoveryAt ? Boolean(lastHealthyAt && lastHealthyAt >= lastDiscoveryAt) : null;
  const known = {
    id: agent.id, cardUrl: agent.cardUrl, source: agent.source, nickname: agent.nickname, streamReplaysChunks: agent.streamReplaysChunks ?? false,
    checkedAt: lastDiscoveryAt?.toISOString() ?? null, reachedAt: lastHealthyAt?.toISOString() ?? null, reachable,
  };
  const operable = operableSkills(access, agent.id, stored.card?.normalizedCardJson);
  const permission = { canOperate: operable === null || operable.length > 0, operableSkills: operable };
  if (!stored.card) return { ...known, ...permission, ...(reachable === false ? { error: "The agent has not answered yet." } : {}) };
  const whole = stored.card.normalizedCardJson as Record<string, unknown>;
  const card = filterCard(access, agent.id, whole) as Record<string, unknown> & Pick<CatalogEntry, "name" | "description" | "skills">;
  const connection = connectionOf(whole, understood);
  return {
    ...known, name: card.name, description: card.description, skills: card.skills, card, trust: stored.card.signatureStatus, connection,
    // Extra skills of the extended card are only for people who may read the whole agent.
    ...(stored.extended && access.allows(agent.id, "read") ? { extendedCard: viewExtendedCard(stored.extended.normalizedCardJson, stored.extended.fetchedAt) } : {}),
    extensions: { required: connection.required, unsupportedRequired: connection.unsupportedRequired, override: agent.extensionOverride ?? false },
    ...permission,
  };
}

export class AgentCatalogService {
  private readonly environmentUrls: Set<string>;

  constructor(
    private readonly agents: AgentRepository,
    private readonly organizationId: string,
    environmentUrls: string[],
    private readonly clock: Clock = { now: () => new Date() },
    private readonly createId: () => string = randomUUID,
  ) {
    this.environmentUrls = new Set(environmentUrls.map(validateCardUrl));
  }

  private createAgent(cardUrl: string, source: AgentRecord["source"]): AgentRecord {
    const now = this.clock.now();
    return {
      id: this.createId(), organizationId: this.organizationId, cardUrl, source,
      enabled: true, displayName: null, nickname: null, description: null, protocolSnapshotVersion: null,
      lastDiscoveryAt: null, lastHealthyAt: null, createdAt: now, updatedAt: now,
    };
  }

  /** The agent at this address, or a new one. Agents from before addresses were normalized keep their spelling, and some exist twice: the one in use counts. */
  private async at(cardUrl: string, source: AgentRecord["source"], spelling = cardUrl): Promise<{ agent: AgentRecord; created: boolean }> {
    const same = (await this.agents.listByOrganization(this.organizationId)).filter((agent) => validateCardUrl(agent.cardUrl) === cardUrl);
    const known = same.find((agent) => agent.enabled) ?? same[0];
    if (known) return { agent: known, created: false };
    const wanted = this.createAgent(spelling, source);
    const agent = await this.agents.getOrCreate(wanted);
    return { agent, created: agent.id === wanted.id };
  }

  /** Replaying a legacy import never enables an existing removed record. Returns the IDs of the agents that are new. */
  async importLegacy(cardUrls: string[]): Promise<string[]> {
    const added: string[] = [];
    for (const cardUrl of cardUrls) {
      // Kept as it was written, because the oldest links to an agent are made from it (`legacyAgentIdFromCardUrl`).
      const { agent, created } = await this.at(validateCardUrl(cardUrl), "managed", cardUrl.trim());
      if (created) added.push(agent.id);
      if (agent.source === "env") {
        await this.agents.updateRegistration(this.organizationId, agent.id, {
          source: "managed", enabled: agent.enabled, updatedAt: this.clock.now(),
        });
      }
    }
    return added;
  }

  async seedEnvironment() {
    for (const cardUrl of this.environmentUrls) {
      const { agent } = await this.at(cardUrl, "env");
      if (!agent.enabled) {
        await this.agents.updateRegistration(this.organizationId, agent.id, {
          source: agent.source, enabled: true, updatedAt: this.clock.now(),
        });
      }
    }
  }

  async list(): Promise<RegisteredAgent[]> {
    const agents = await this.agents.listByOrganization(this.organizationId);
    const fromEnvironment = (agent: AgentRecord) => this.environmentUrls.has(validateCardUrl(agent.cardUrl));
    return agents.filter((agent) => agent.enabled && (agent.source === "managed" || fromEnvironment(agent)))
      .map((agent) => ({
        id: agent.id, cardUrl: agent.cardUrl, ...(agent.nickname ? { nickname: agent.nickname } : {}),
        source: fromEnvironment(agent) ? "env" : agent.source,
        ...(agent.extensionOverride ? { extensionOverride: true } : {}),
        ...(agent.streamReplaysChunks ? { streamReplaysChunks: true } : {}),
      }));
  }

  async get(id: string) {
    return (await this.list()).find((agent) =>
      agent.id === id || legacyAgentIdFromCardUrl(agent.cardUrl) === id);
  }

  /** Sets or clears (empty or null) an agent's nickname; throws if another enabled agent has it. Returns the stored nickname. */
  async setNickname(id: string, nickname: string | null): Promise<string | null> {
    const agent = await this.get(id);
    if (!agent) throw new Error("Unknown agent.");
    const normalized = normalizeNickname(nickname);
    if (normalized) assertNicknameFree(await this.agents.listByOrganization(this.organizationId), agent.id, normalized);
    await this.agents.setNickname(this.organizationId, agent.id, normalized, this.clock.now());
    return normalized;
  }

  /** Registering a card URL again keeps its record; a nickname given with it replaces the old one. */
  async add(cardUrl: string, nickname?: string | null): Promise<RegisteredAgent> {
    const validated = validateCardUrl(cardUrl);
    const wanted = normalizeNickname(nickname);
    const isEnvironment = this.environmentUrls.has(validated);
    const { agent } = await this.at(validated, isEnvironment ? "env" : "managed");
    if (!agent.enabled || (!isEnvironment && agent.source !== "managed")) {
      await this.agents.updateRegistration(this.organizationId, agent.id, {
        source: isEnvironment ? agent.source : "managed", enabled: true, updatedAt: this.clock.now(),
      });
    }
    const stored = wanted ? await this.setNickname(agent.id, wanted) : agent.nickname ?? null;
    return { id: agent.id, cardUrl: agent.cardUrl, source: isEnvironment ? "env" : "managed", ...(stored ? { nickname: stored } : {}) };
  }

  async remove(id: string): Promise<boolean> {
    const agent = await this.get(id);
    if (!agent || agent.source === "env") return false;
    // Retain identity and history for task references and repeatable imports.
    return this.agents.updateRegistration(this.organizationId, agent.id, {
      source: "managed", enabled: false, updatedAt: this.clock.now(),
    });
  }

  /**
   * The caller commits snapshot and discovery metadata in one transaction. The agent is looked up by its own ID, not in the list:
   * a worker sends to agents of `A2A_REGISTERED_AGENTS` without having that variable.
   */
  async recordDiscovery(id: string, answered: AgentDiscoverySnapshot) {
    const snapshot = storable(answered);
    const agent = await this.agents.findById(this.organizationId, id);
    if (!agent?.enabled) throw new Error("Unknown agent.");
    const now = this.clock.now();
    const next = { resolvedCardUrl: snapshot.resolvedCardUrl, rawCardJson: snapshot.rawCardJson, normalizedCardJson: snapshot.normalizedCardJson,
      complianceJson: snapshot.complianceJson, digest: snapshot.digest, signatureStatus: snapshot.signatureStatus ?? "unverified" };
    const newest = await this.agents.findLatestCardSnapshot(agent.id);
    if (!newest || !sameCard(newest, next)) await this.agents.appendCardSnapshot({ ...next, kind: "public", id: this.createId(), agentId: agent.id, fetchedAt: now });
    await this.agents.updateDiscovery(this.organizationId, agent.id, {
      displayName: snapshot.displayName, description: snapshot.description,
      protocolSnapshotVersion: snapshot.protocolSnapshotVersion && cut(snapshot.protocolSnapshotVersion, 100),
      lastDiscoveryAt: now, lastHealthyAt: now, updatedAt: now,
    });
  }

  /** Only the time of the check changes, so the agent counts as unreachable and its last card stays. */
  async recordFailure(id: string) {
    const stored = await this.agents.findById(this.organizationId, id);
    if (!stored?.enabled) throw new Error("Unknown agent.");
    await this.agents.updateDiscovery(this.organizationId, stored.id, { displayName: stored.displayName, description: stored.description,
      protocolSnapshotVersion: stored.protocolSnapshotVersion, lastDiscoveryAt: this.clock.now(), lastHealthyAt: stored.lastHealthyAt, updatedAt: stored.updatedAt });
  }
}

type CardContent = Pick<AgentCardSnapshotRecord, "resolvedCardUrl" | "normalizedCardJson" | "complianceJson" | "digest" | "signatureStatus">;

/** The same bytes can still lead to another trust status, normalized form or report after a change of keys or of Taskbay. */
function sameCard(a: CardContent, b: CardContent) {
  return a.digest === b.digest && a.signatureStatus === b.signatureStatus && a.resolvedCardUrl === b.resolvedCardUrl &&
    canonicalJson(a.normalizedCardJson) === canonicalJson(b.normalizedCardJson) && canonicalJson(a.complianceJson) === canonicalJson(b.complianceJson);
}
