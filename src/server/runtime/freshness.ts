import type { MikroORM } from "@mikro-orm/core";
import type { PersonActor } from "../application/ports/actor";
import { AuthenticationError } from "../application/ports/identity";
import type { RealtimePublisher } from "../application/ports/realtime";
import { FreshnessDispatcher } from "../application/services/task-freshness";
import { DatabaseFreshness } from "../adapters/db/database-freshness";
import { CoalescedFreshnessReader } from "../adapters/live/coalesced-freshness";
import { freshnessStream } from "../adapters/live/freshness-stream";
import { localFreshness } from "../adapters/live/in-process-freshness";
import { loadDatabaseConfig } from "../adapters/db/config";
import { withJobEntityManager, withRequestEntityManager } from "../adapters/db/orm";
import { createPersistenceRepositories } from "../adapters/db/repositories";
import { accessFor } from "./access";

export function runtimeFreshness() {
  return loadDatabaseConfig().profile === "pglite" ? localFreshness() : new DatabaseFreshness();
}

// One shared reader per process (surviving HMR) so open streams share database reads.
type SharedGlobal = typeof globalThis & { __a2aSharedFreshness?: CoalescedFreshnessReader };
function liveFreshnessReader() {
  if (loadDatabaseConfig().profile === "pglite") return localFreshness();
  const state = globalThis as SharedGlobal;
  return state.__a2aSharedFreshness ??= new CoalescedFreshnessReader(new DatabaseFreshness());
}

/** Tells this person's open pages that something in their organization changed, without saying what. It ends within a minute, and the page then opens a new one. Someone who was deactivated is told nothing more. */
export async function openFreshness(actor: PersonActor, signal: AbortSignal, orm?: MikroORM) {
  const check = () => withRequestEntityManager((em) => accessFor(em, actor), orm);
  await check();
  const reader = liveFreshnessReader();
  await reader.readToken(actor.organizationId); // Fail before the caller has sent streaming headers.
  return freshnessStream(reader, actor.organizationId, signal, { allowed: () => check().then(() => true, (error) => {
    if (error instanceof AuthenticationError) return false;
    throw error;
  }) });
}

export function createFreshnessDispatcher(options: { orm?: MikroORM; publisher?: RealtimePublisher } = {}) {
  return new FreshnessDispatcher({ run: (work) => withJobEntityManager((em) => em.transactional((tx) =>
    work(createPersistenceRepositories(tx).outbox)), options.orm) }, options.publisher ?? runtimeFreshness());
}
