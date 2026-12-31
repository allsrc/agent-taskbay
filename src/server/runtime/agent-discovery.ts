import { createHash } from "node:crypto";
import type { MikroORM } from "@mikro-orm/core";
import type { CatalogEntry } from "../../shared/agent-types";
import { agentConnection } from "../adapters/a2a/agent-connection";
import { understoodExtensions } from "../adapters/a2a/extension-config";
import { discoverAgent } from "../adapters/a2a/gateway";
import { AgentEntity } from "../adapters/db/entities";
import { withRequestEntityManager } from "../adapters/db/orm";
import type { PersonActor } from "../application/ports/actor";
import type { AgentDirectory, RegisteredAgent } from "../application/ports/agent-registry";
import { filterCard } from "../application/services/access-policy";
import { connectionOf } from "../application/services/agent-catalog";
import { authorize } from "../application/services/authorization";
import type { JsonValue } from "../domain/persistence-model";
import { accessFor } from "./access";
import { agentCredentials } from "./agent-credentials";
import { agentRegistry } from "./agent-registry";
import { ensureDiscoveryCursorsFor } from "./discovery-cursors";

/** How long an agent has to answer with its card, sign-in at its token server included. */
export const CHECK_TIMEOUT_MS = 10_000;
/** An answer younger than this is not asked for again when the list is read. */
export const CARD_FRESH_MS = 60_000;

interface CheckOptions { registry?: AgentDirectory; orm?: MikroORM; timeoutMs?: number }
type Discovery = Awaited<ReturnType<typeof discoverAgent>>;

// On the global object, because Next.js bundles each route on its own.
const shared = globalThis as typeof globalThis & { __agentTaskbayAgentChecks?: Map<string, Promise<Discovery>> };
const running = shared.__agentTaskbayAgentChecks ??= new Map<string, Promise<Discovery>>();

/** The deadline covers everything: a card may be looked for at three addresses, each after a slow name lookup. */
async function withinTime<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`The agent did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
  });
  try { return await Promise.race([work, deadline]); } finally { clearTimeout(timer); }
}

async function askForCard(actor: PersonActor, agent: RegisteredAgent, timeoutMs: number, orm?: MikroORM) {
  const row = await withRequestEntityManager((em) => em.findOne(AgentEntity, { id: agent.id, organizationId: actor.organizationId, enabled: true }), orm);
  if (!row || row.cardUrl !== agent.cardUrl) throw new Error("Unknown agent.");
  return discoverAgent({ ...await agentConnection(row, agentCredentials(orm)), timeoutMs });
}

async function askAndRecord(actor: PersonActor, agent: RegisteredAgent, { registry = agentRegistry(), orm, timeoutMs = CHECK_TIMEOUT_MS }: CheckOptions) {
  // Others may be waiting for this check, so its outcome must not depend on what the person who started it may still do when it ends.
  const outcomes = registry.outcomes(actor.organizationId);
  try {
    const discovery = await withinTime(askForCard(actor, agent, timeoutMs, orm), timeoutMs);
    const { card } = discovery;
    await outcomes.recordDiscovery(agent.id, {
      signatureStatus: discovery.trust ?? "unsigned",
      resolvedCardUrl: discovery.resolvedCardUrl ?? null,
      rawCardJson: discovery.rawCard as JsonValue,
      normalizedCardJson: card as JsonValue,
      complianceJson: JSON.parse(JSON.stringify(discovery.report)) as JsonValue,
      digest: createHash("sha256").update(JSON.stringify(discovery.rawCard)).digest("hex"),
      displayName: typeof card.name === "string" ? card.name.slice(0, 300) : null,
      description: typeof card.description === "string" ? card.description : null,
      protocolSnapshotVersion: discovery.report.version,
    }).catch((cause: unknown) => {
      // Whoever asked reads this message, so it must not be the database's. It happens when a card holds text a database cannot store.
      throw new Error("The agent answered, but its card could not be stored.", { cause });
    });
    // An agent in automatic discovery needs list cursors; the first card is what tells us its tenants. Best effort: the worker also does this at start.
    await ensureDiscoveryCursorsFor(agent.id, orm).catch(() => undefined);
    return discovery;
  } catch (error) {
    // Also when the card could not be stored: an agent must not look as if it were being checked for ever.
    await outcomes.recordFailure(agent.id).catch(() => undefined);
    throw error;
  }
}

/** One check per agent at a time in this process. Whoever asks meanwhile gets the same answer. Only for someone who may see the agent. */
function check(actor: PersonActor, agent: RegisteredAgent, options: CheckOptions): Promise<Discovery> {
  const current = running.get(agent.id);
  if (current) return current;
  const attempt = askAndRecord(actor, agent, options).finally(() => { running.delete(agent.id); });
  running.set(agent.id, attempt);
  return attempt;
}

/** Asks an agent for its card now and stores the outcome. Returns the card as this person may see it. */
export async function checkAgent(actor: PersonActor, agent: RegisteredAgent, options: CheckOptions = {}) {
  if (!await (options.registry ?? agentRegistry()).as(actor).get(agent.id)) throw new Error("Unknown agent.");
  const discovery = await check(actor, agent, options);
  // Asked again, because the answer can take a while and this person's access can have changed since.
  const access = await withRequestEntityManager((em) => accessFor(em, actor), options.orm);
  if (!access.discovers(agent.id)) throw new Error("Unknown agent.");
  const card = filterCard(access, agent.id, discovery.card);
  // The report names skills, so a person who sees only some of them gets its result without the findings.
  const report = card === discovery.card ? discovery.report : { ...discovery.report, issues: [], passed: [] };
  return { card, trust: discovery.trust, report };
}

/**
 * The agents this person may see, from stored cards. It waits for no agent: `checks` settles when the agents whose answer is
 * missing or old were asked again, and never rejects.
 */
export async function listAgents(actor: PersonActor, options: CheckOptions = {}): Promise<{ agents: CatalogEntry[]; checks: Promise<unknown> }> {
  const agents = await (options.registry ?? agentRegistry()).as(actor).catalog(understoodExtensions());
  const due = agents.filter((agent) => !agent.checkedAt || Date.now() - Date.parse(agent.checkedAt) >= CARD_FRESH_MS);
  const checks = Promise.allSettled(due.map((agent) => check(actor, agent, options)));
  return { agents: agents.map((agent) => ({ ...agent, checking: running.has(agent.id) })), checks };
}

/** Reads a card without registering the agent, so without a credential. */
export async function previewAgentCard(actor: PersonActor, cardUrl: string, timeoutMs = CHECK_TIMEOUT_MS) {
  authorize(actor, "administer");
  const { card, resolvedCardUrl, report } = await withinTime(discoverAgent({ cardUrl, auth: { type: "none" }, headers: {}, timeoutMs }), timeoutMs);
  return { card, resolvedCardUrl, report, connection: connectionOf(card, understoodExtensions()) };
}
