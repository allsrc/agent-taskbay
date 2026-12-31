import { z } from "zod";
import type { PersonActor } from "@/server/application/ports/actor";
import { AuthenticationError, AuthorizationError } from "@/server/application/ports/identity";
import { AccessAdminError, grantService, peopleService, readAccessAdministration, signInIssuer, teamService } from "@/server/runtime/access-administration";
import { authenticatedRoute } from "@/server/http/authenticated-route";
import { readJsonRequest, RequestValidationError } from "@/server/http/request-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uuid = z.string().uuid();
const role = z.enum(["admin", "operator", "viewer"]);
const mutation = z.discriminatedUnion("action", [
  z.object({ action: z.literal("createTeam"), name: z.string().trim().min(1).max(200) }).strict(),
  z.object({ action: z.enum(["addTeamMember", "removeTeamMember"]), teamId: uuid, membershipId: uuid }).strict(),
  z.object({ action: z.enum(["disableTeam", "enableTeam"]), teamId: uuid }).strict(),
  z.object({ action: z.literal("grant"), agentId: uuid, skillId: z.string().min(1).max(255).nullable(),
    subjectType: z.enum(["organization", "membership", "team"]), subjectId: uuid, permission: z.enum(["read", "operate"]) }).strict(),
  z.object({ action: z.literal("revokeGrant"), grantId: uuid }).strict(),
  z.object({ action: z.literal("provisionMember"), subject: z.string().trim().min(1).max(255), displayName: z.string().trim().min(1).max(200), role }).strict(),
  z.object({ action: z.literal("changeRole"), membershipId: uuid, role }).strict(),
  z.object({ action: z.enum(["deactivateMember", "reactivateMember"]), membershipId: uuid }).strict(),
]);

async function change(actor: PersonActor, input: z.infer<typeof mutation>): Promise<unknown> {
  const { organizationId } = actor;
  switch (input.action) {
    case "createTeam": return teamService().create(actor, organizationId, input.name);
    case "addTeamMember": return teamService().addMember(actor, organizationId, input.teamId, input.membershipId);
    case "removeTeamMember": return teamService().removeMember(actor, organizationId, input.teamId, input.membershipId);
    case "disableTeam": case "enableTeam": return teamService().setEnabled(actor, organizationId, input.teamId, input.action === "enableTeam");
    case "grant": return grantService().grant(actor, organizationId, input);
    case "revokeGrant": return grantService().revoke(actor, organizationId, input.grantId);
    case "provisionMember": return peopleService().add(actor, organizationId, { issuer: signInIssuer(), subject: input.subject, displayName: input.displayName, role: input.role });
    case "changeRole": return peopleService().changeRole(actor, organizationId, input.membershipId, input.role);
    case "deactivateMember": return peopleService().deactivate(actor, organizationId, input.membershipId);
    case "reactivateMember": return peopleService().reactivate(actor, organizationId, input.membershipId);
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** A refusal is shown as it is. Anything else becomes a fixed text, so a database error never reaches the browser. */
function failure(error: unknown) {
  if (error instanceof AccessAdminError) return json({ error: { message: error.message, kind: error.code } }, error.status);
  if (error instanceof RequestValidationError) return json({ error: { message: error.message } }, error.status);
  if (error instanceof AuthenticationError || error instanceof AuthorizationError) throw error; // Worded by `authenticatedRoute`.
  console.error(`[agent-taskbay] access administration failed: ${error instanceof Error ? error.name : "Error"}`);
  return json({ error: { message: "Something went wrong on the server. Try again." } }, 500);
}

async function handleGET(_request: Request, _context: unknown, actor: PersonActor) {
  try { return json(await readAccessAdministration(actor)); } catch (error) { return failure(error); }
}
async function handlePOST(request: Request, _context: unknown, actor: PersonActor) {
  try {
    const parsed = mutation.safeParse(await readJsonRequest(request));
    if (!parsed.success) return json({ error: { message: "Invalid access management request.", kind: "invalid" } }, 400);
    await change(actor, parsed.data);
    return json({ updated: true });
  } catch (error) { return failure(error); }
}
export const GET = authenticatedRoute("administer", handleGET, "web");
export const POST = authenticatedRoute("administer", handlePOST, "web");
