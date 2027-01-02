import { NextResponse } from "next/server";
import type { PersonActor } from "@/server/application/ports/actor";
import { apiError } from "@/server/http/api-response";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { checkAgent } from "@/server/runtime/agent-discovery";
import { agentRegistry } from "@/server/runtime/agent-registry";
import { readExtendedCard } from "@/server/runtime/extended-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ agentId: string }> };

/** Asks the agent for its card now, for up to 10 seconds, and stores the answer. The list never waits like this. */
async function handleGET(_request: Request, context: Context, actor: PersonActor) {
  try {
    const agent = await agentRegistry().as(actor).get((await context.params).agentId);
    if (!agent) return NextResponse.json({ error: { message: "Unknown agent." } }, { status: 404 });
    const { card, trust, report } = await checkAgent(actor, agent);
    return NextResponse.json(
      { id: agent.id, cardUrl: agent.cardUrl, source: agent.source, card, trust, report, extendedCard: await readExtendedCard(actor, agent.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return apiError(error);
  }
}

/** Removes an agent that was added in the console. One from the environment stays until it leaves the environment. */
async function handleDELETE(_request: Request, context: Context, actor: PersonActor) {
  try {
    const registry = agentRegistry().as(actor);
    const agent = await registry.get((await context.params).agentId);
    if (!agent) return NextResponse.json({ error: { message: "Unknown agent." } }, { status: 404 });
    if (agent.source === "env") {
      return NextResponse.json(
        { error: { message: "This agent comes from A2A_REGISTERED_AGENTS and can't be removed from the UI." } },
        { status: 409 },
      );
    }
    if (!await registry.remove(agent.id)) return NextResponse.json({ error: { message: "Agent could not be removed." } }, { status: 409 });
    return NextResponse.json({ removed: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiError(error, 500);
  }
}

export const GET = authenticatedRoute("read", handleGET, "web");
export const DELETE = authenticatedRoute("administer", handleDELETE, "web");
