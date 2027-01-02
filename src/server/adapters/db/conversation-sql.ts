import { COMMAND_TOPIC } from "../../application/ports/command-dispatch";
import { IGNORED_AT_ENDS_ESCAPED } from "../../domain/conversation";

/**
 * `conversationKey` in SQL, or null for an ID that names no conversation. The index `idx_tasks_conversation` is made of exactly this text,
 * which Migration0014 repeats, and PostgreSQL uses it only while the two agree.
 */
export const contextSql = (id: string) => `nullif(translate(btrim(${id}, E'${IGNORED_AT_ENDS_ESCAPED}'), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), '')`;

/**
 * The key that messages of one conversation share in the queue, as `orderingKey` makes it. Only the queue says which conversation a message
 * was for whose answer was lost: by this key, and as `conversation` in the payload. `scope` is already a compared ID. Queue rows of such
 * messages are kept for 30 days.
 */
export const laneSql = (agentId: string, scope: string) => `${agentId}::text || ':' || encode(sha256(convert_to('{"scope":' || to_json(${scope})::text || '}', 'UTF8')), 'hex')`;
export const LANE_TOPIC = `'${COMMAND_TOPIC}'`;
