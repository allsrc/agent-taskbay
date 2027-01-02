import { RateLimitError } from "@/server/application/ports/rate-limit";
import { describeError, retryAfter } from "@/server/http/api-response";
import { readRequestBytes } from "@/server/http/request-guard";
import { receiveChannelRequest } from "@/server/runtime/channels/inbox";

export const runtime = "nodejs";
const MAX_BYTES = 1024 * 1024;
const LOG_EVERY_MS = 60_000;
let loggedAt = -Infinity;

const answer = (status: number, body: unknown = null, headers: Record<string, string> = {}) => {
  const init = { status, headers: { "Cache-Control": "no-store", ...headers } };
  return body === null ? new Response(null, init) : Response.json(body, init);
};

/**
 * Slack and Teams call this, and so can anybody else. There is no session: a request counts only if the platform provably sent it, and nothing else about the caller is
 * looked at. Whoever is refused learns nothing but the status. A press is confirmed only after it was saved, and never with what became of it.
 */
export async function POST(request: Request, context: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await context.params;
  // Too large, or broken off.
  const body = await readRequestBytes(request, MAX_BYTES).catch(() => undefined);
  if (!body) return answer(400);
  try {
    const received = await receiveChannelRequest(channelId, { header: (name) => request.headers.get(name), body });
    return answer(received.status, received.body);
  } catch (error) {
    if (error instanceof RateLimitError) return answer(429, null, retryAfter(error));
    // Anybody can send a thousand of these while the database is away.
    if (Date.now() - loggedAt >= LOG_EVERY_MS) { loggedAt = Date.now(); console.error(`[agent-taskbay] a request to a channel could not be saved: ${describeError(error)}`); }
    return answer(503);
  }
}
