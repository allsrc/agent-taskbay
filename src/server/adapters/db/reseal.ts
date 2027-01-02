import type { EntityManager } from "@mikro-orm/core";
import type { Sealed } from "../../domain/channel-model";
import { DatabaseChannelRepository } from "./channel-repository";
import { AgentCredentialEntity, ChannelEntity } from "./entities";
import { keyRing, resealValue } from "./secret-box";

interface Row extends Sealed { id: string; what: string }
/** One table with sealed values. `write` answers false when the stored value is not `from` any more: somebody saved another one meanwhile, and that has the new key. */
interface Place { read(em: EntityManager, active: string, after: string, limit: number): Promise<Row[]>; write(em: EntityManager, id: string, from: Sealed, to: Sealed): Promise<boolean> }

const PLACES: readonly Place[] = [
  { read: async (em, active, after, limit) => (await em.find(AgentCredentialEntity, { keyId: { $ne: active }, ...(after ? { id: { $gt: after } } : {}) }, { orderBy: { id: "asc" }, limit }))
      .map(({ id, agentId, ciphertext, keyId }) => ({ id, ciphertext, keyId, what: `the credential of agent ${agentId}` })),
    write: async (em, id, from, to) => await em.nativeUpdate(AgentCredentialEntity, { id, ...from }, { ...to }) > 0 },
  { read: async (em, active, after, limit) => (await em.find(ChannelEntity, { secretKeyId: { $ne: active }, secretCiphertext: { $ne: null }, ...(after ? { id: { $gt: after } } : {}) }, { orderBy: { id: "asc" }, limit }))
      .map(({ id, organizationId, kind, secretCiphertext, secretKeyId }) => ({ id, ciphertext: secretCiphertext!, keyId: secretKeyId!, what: `the secret of ${kind} in organization ${organizationId}` })),
    write: (em, id, from, to) => em.transactional((tx) => new DatabaseChannelRepository(tx).reseal(id, from, to)) },
];

/**
 * Seals every stored secret of every organization with the active key: the credentials of agents, also revoked ones, and the secrets of channels.
 * Nothing else about them changes. It may run while Taskbay works, and again after it was interrupted. What cannot be opened stays as it is and is
 * named, so the old keys are needed until nothing is.
 */
export async function resealEverything(em: EntityManager, batch = 100): Promise<{ sealed: number; unreadable: string[] }> {
  const { active } = keyRing(), unreadable: string[] = [];
  let sealed = 0;
  for (const place of PLACES) {
    for (let after = "", rows: Row[]; (rows = await place.read(em.fork(), active, after, batch)).length; after = rows.at(-1)!.id) {
      for (const { id, what, ciphertext, keyId } of rows) {
        const next = await resealValue({ ciphertext, keyId }).catch(() => undefined);
        if (!next) unreadable.push(what);
        else if (await place.write(em.fork(), id, { ciphertext, keyId }, next)) sealed++;
      }
    }
  }
  return { sealed, unreadable };
}
