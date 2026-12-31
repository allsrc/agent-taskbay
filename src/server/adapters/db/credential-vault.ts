import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { SystemActor } from "../../application/ports/actor";
import type { CredentialBinding, CredentialVault } from "../../application/ports/security";
import { DatabaseAuditLog } from "./audit-log";
import { credentialBindingSchema } from "./credential-schema";
import { AgentCredentialEntity, AgentEntity } from "./entities";
import { ExplainedError } from "../../domain/explained-error";
import { openSealed, sealValue } from "./secret-box";

/** The type in the header of every stored agent credential. A value of another type does not open as one. */
const CREDENTIAL = "a2a-agent-credential";
export class EncryptedDatabaseCredentialVault implements CredentialVault {
  constructor(private readonly em: EntityManager) {}
  async resolve(organizationId: string, agentId: string): Promise<CredentialBinding | undefined> {
    const row = await this.em.findOne(AgentCredentialEntity, { organizationId, agentId });
    if (!row) return;
    // Disabled bindings fail closed; they never silently downgrade to anonymous.
    if (!row.enabled) throw new ExplainedError("Agent credentials are disabled.");
    try {
      const payload = await openSealed(CREDENTIAL, row) as { organizationId?: string; agentId?: string; binding?: unknown };
      if (payload.organizationId !== organizationId || payload.agentId !== agentId) throw new Error();
      return credentialBindingSchema.parse(payload.binding);
    } catch { throw new ExplainedError("Credential vault unavailable."); }
  }
  async store(actor: SystemActor, organizationId: string, agentId: string, binding: CredentialBinding) {
    const validated = credentialBindingSchema.parse(binding);
    if (!await this.em.findOne(AgentEntity, {id: agentId, organizationId, enabled: true})) throw new Error("Unknown agent.");
    const sealed = await sealValue(CREDENTIAL, {organizationId, agentId, binding: validated});
    await this.em.transactional(async (tx) => {
      await tx.upsert(AgentCredentialEntity, {id: randomUUID(), organizationId, agentId, kind: validated.credential.type,
        ...sealed, enabled: true, updatedAt: new Date() },
        {onConflictFields: ["organizationId", "agentId"], onConflictMergeFields: ["kind", "ciphertext", "keyId", "enabled", "updatedAt"]});
      await new DatabaseAuditLog(tx).append(organizationId, actor, { action: "credential.rotated", targetId: agentId, agentId });
    });
  }
  async revoke(actor: SystemActor, organizationId: string, agentId: string) {
    await this.em.transactional(async (tx) => {
      await tx.nativeUpdate(AgentCredentialEntity, {organizationId, agentId}, {enabled: false, updatedAt: new Date()});
      await new DatabaseAuditLog(tx).append(organizationId, actor, { action: "credential.revoked", targetId: agentId, agentId });
    });
  }
}
