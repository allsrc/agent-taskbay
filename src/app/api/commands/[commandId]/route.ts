import { authenticatedRoute } from "@/server/http/authenticated-route";
import { apiError } from "@/server/http/api-response";
import type { PersonActor } from "@/server/application/ports/actor";
import { commandView } from "@/server/application/services/command-query";
import { readCommand } from "@/server/runtime/commands";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(_request: Request, context: { params: Promise<{ commandId: string }> }, actor: PersonActor) {
  try {
    const command = await readCommand(actor, (await context.params).commandId);
    return command ? Response.json({ command: commandView(command) }, { headers: { "Cache-Control": "no-store" } }) :
      Response.json({ error: { message: "Command not found." } }, { status: 404 });
  } catch (error) { return apiError(error, 500); }
}

export const GET = authenticatedRoute("read", handleGET, "web");
