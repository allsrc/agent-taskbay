import { authenticatedRoute } from "@/server/http/authenticated-route";
import { agentRegistry } from "@/server/runtime/agent-registry";
import type { PersonActor } from "@/server/application/ports/actor";
import { readJsonRequest } from "@/server/http/request-guard";
import { apiError } from "@/server/http/api-response";
import { CommandError } from "@/server/application/services/task-command";
import { agUiEnabled, startAgUiRun } from "@/server/runtime/ag-ui";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handlePOST(request: Request, context: { params: Promise<{ agentId: string }> }, actor: PersonActor) {
  if (!agUiEnabled()) return Response.json({ error: { message: "The AG-UI adapter is not enabled." } }, { status: 404 });
  const agent = await agentRegistry().as(actor).get((await context.params).agentId);
  if (!agent) return Response.json({ error: { message: "Unknown agent." } }, { status: 404 });
  try {
    const events = await startAgUiRun(actor, agent.id, await readJsonRequest<unknown>(request), request.signal);
    return new Response(events, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
  } catch (error) {
    if (error instanceof Error && "status" in error) return apiError(error);
    // Not a refusal but a failure of our own. Its text can name parts of the database, so it is neither sent nor logged.
    console.error(`An AG-UI run could not be started. ${error instanceof Error ? error.name : "Error"}`);
    return apiError(new CommandError("The run could not be started. Try again with the same runId.", 503));
  }
}

export const POST = authenticatedRoute("operate", handlePOST, "ag-ui");
