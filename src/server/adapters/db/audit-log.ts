import { randomUUID } from "node:crypto";
import type { EntityManager } from "@mikro-orm/core";
import type { AuditAuthor, AuditFact, AuditLog } from "../../application/ports/audit-log";
import type { JsonValue } from "../../domain/persistence-model";
import { SecurityAuditEntity } from "./entities";

/** Fixed facts only, never request bodies, provider claims or exception messages. A repeated key writes nothing. */
export async function writeAudit(em: EntityManager, row: {
  organizationId: string; actorType: "user" | "system" | "agent"; actorUserId?: string; action: string; targetId: string;
  eventKey?: string; agentId?: string | null; taskId?: string | null; surface?: string; dataJson?: JsonValue;
}) {
  await em.upsert(SecurityAuditEntity, { id: randomUUID(), organizationId: row.organizationId, actorUserId: row.actorUserId ?? null, actorType: row.actorType,
    action: row.action, targetId: row.targetId, eventKey: row.eventKey ?? randomUUID(), createdAt: new Date(),
    agentId: row.agentId ?? null, taskId: row.taskId ?? null, surface: row.surface ?? null, dataJson: row.dataJson ?? null },
  { onConflictFields: ["eventKey"], onConflictAction: "ignore" });
}

export class DatabaseAuditLog implements AuditLog {
  constructor(private readonly em: EntityManager) {}

  async append(organizationId: string, author: AuditAuthor, fact: AuditFact) {
    const { data, ...rest } = fact;
    const row = { ...rest, organizationId, ...(data ? { dataJson: data } : {}) };
    switch (author.kind) {
      case "person":
        if (author.organizationId !== organizationId) throw new Error("An audit entry belongs to the organization of the person who acted.");
        return writeAudit(this.em, { ...row, actorType: "user", actorUserId: author.userId, surface: author.surface });
      case "system": return writeAudit(this.em, { ...row, actorType: "system", dataJson: { ...data, reason: author.reason } });
      case "agent": return writeAudit(this.em, { ...row, actorType: "agent" });
      default: throw new Error(`Unknown kind of author: ${String((author satisfies never as { kind?: unknown }).kind)}`);
    }
  }
}
