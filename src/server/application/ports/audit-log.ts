import type { AuditAction } from "../../../shared/audit-actions";
import type { JsonValue } from "../../domain/persistence-model";
import type { Actor } from "./actor";

export interface AuditFact {
  action: AuditAction; targetId: string;
  /** Deterministic for facts that a retry may repeat; random when left out. */
  eventKey?: string;
  agentId?: string | null; taskId?: string | null;
  /** Fixed facts only: never request bodies, provider claims, exception text or note content. */
  data?: Record<string, JsonValue>;
}
/** `agent` is a fact an agent caused, such as the approval request it opened. */
export type AuditAuthor = Actor | { readonly kind: "agent" };
export interface AuditLog { append(organizationId: string, author: AuditAuthor, fact: AuditFact): Promise<void> }
