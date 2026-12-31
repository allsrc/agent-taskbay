import { COMMAND_TOPIC } from "../../application/ports/command-dispatch";

/** `conversationKey` in SQL, or null for an ID that names no conversation. */
export const contextSql = (id: string) => `nullif(translate(btrim(${id}, E' \\t\\r\\n{}'), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'), '')`;

/**
 * The key that messages of one conversation share in the queue, as `orderingKey` makes it. A message whose answer was lost says nowhere
 * else in the database which conversation it was for. `scope` is already a compared ID. Queue rows of such messages are kept for 30 days.
 */
export const laneSql = (agentId: string, scope: string) => `${agentId}::text || ':' || encode(sha256(convert_to('{"scope":' || to_json(${scope})::text || '}', 'UTF8')), 'hex')`;
export const LANE_TOPIC = `'${COMMAND_TOPIC}'`;
