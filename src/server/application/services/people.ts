import type { Actor } from "../ports/actor";
import { AuthorizationError, type OrganizationRole } from "../ports/identity";
import { AccessAdminError, type AccessAdministrationPorts, type AccessAdministrationUnitOfWork, type Member } from "../ports/people";
import { authorize } from "./authorization";
import { endLinksOf } from "./channels/my-channels";

const ROLES: readonly OrganizationRole[] = ["admin", "operator", "viewer"];

/** People, teams and access are managed by the organization's administrators, and by Taskbay itself for the command line. */
export function requireAdministrator(actor: Actor, organizationId: string) {
  switch (actor.kind) {
    case "system": return;
    case "person":
      if (actor.organizationId !== organizationId) throw new AuthorizationError();
      return authorize(actor, "administer");
    default: throw new Error(`Unknown kind of actor: ${String((actor satisfies never as { kind?: unknown }).kind)}`);
  }
}

/** One change by an administrator. The role is checked again inside: someone may have taken it away a moment ago. */
export function administer<T>(work: AccessAdministrationUnitOfWork, actor: Actor, organizationId: string, change: (ports: AccessAdministrationPorts) => Promise<T>): Promise<T> {
  requireAdministrator(actor, organizationId);
  return work.run(actor, organizationId, (ports) => { requireAdministrator(ports.actor, organizationId); return change(ports); });
}

/** Trimmed text of 1 to `max` characters. */
export function requireText(value: string, max: number, what: string) {
  const text = value.trim();
  if (!text || text.length > max) throw new AccessAdminError(`Enter ${what} (up to ${max} characters).`, 400, "invalid");
  return text;
}

const unknownPerson = () => new AccessAdminError("Unknown person.", 404, "unknown_person");
const accountDisabled = () => new AccessAdminError("This person's account is disabled on the server, so they can't be added or reactivated.", 409, "account_disabled");

/** Who belongs to an organization, and with which role. The same rules hold for the console, the command line and any later way in. */
export class PeopleService {
  constructor(private readonly work: AccessAdministrationUnitOfWork) {}

  /** Adds a person by the exact ID their sign-in provider knows them by. Someone who is already here gets the role and is turned back on. */
  async add(actor: Actor, organizationId: string, input: { issuer: string; subject: string; displayName: string; role: OrganizationRole }): Promise<string> {
    const issuer = requireText(input.issuer, 1024, "the address of the sign-in provider");
    const subject = requireText(input.subject, 255, "the ID the sign-in provider knows this person by");
    const displayName = requireText(input.displayName, 200, "a name");
    const role = this.role(input.role);
    return administer(this.work, actor, organizationId, async (ports) => {
      const known = await ports.people.findByIdentity(issuer, subject);
      if (known && !known.accountEnabled) throw accountDisabled();
      const member = known && await ports.people.findByUser(organizationId, known.userId);
      if (member) { await this.change(ports, organizationId, member, { role, enabled: true }, "add"); return member.id; }
      const userId = known?.userId ?? await ports.people.addPerson({ issuer, subject, displayName });
      const id = await ports.people.addMember(organizationId, { userId, role });
      await ports.audit.append(organizationId, ports.actor, { action: "member.provisioned", targetId: id, data: { userId, role } });
      return id;
    });
  }

  async changeRole(actor: Actor, organizationId: string, membershipId: string, role: OrganizationRole): Promise<void> {
    const next = this.role(role);
    await this.changeOne(actor, organizationId, membershipId, "change the role of", (member) => ({ role: next, enabled: member.enabled }));
  }

  /** Ends the person's sessions and their links to Slack, email and the like now. Their tasks, approvals and audit entries stay. Who comes back links again. */
  async deactivate(actor: Actor, organizationId: string, membershipId: string): Promise<void> {
    await this.changeOne(actor, organizationId, membershipId, "deactivate", (member) => ({ role: member.role, enabled: false }));
  }

  async reactivate(actor: Actor, organizationId: string, membershipId: string): Promise<void> {
    await this.changeOne(actor, organizationId, membershipId, "reactivate", (member) => {
      if (!member.accountEnabled) throw accountDisabled();
      return { role: member.role, enabled: true };
    });
  }

  private role(role: OrganizationRole) {
    if (!ROLES.includes(role)) throw new AccessAdminError("Choose a role.", 400, "invalid");
    return role;
  }

  private changeOne(actor: Actor, organizationId: string, membershipId: string, what: string, next: (member: Member) => Pick<Member, "role" | "enabled">) {
    return administer(this.work, actor, organizationId, async (ports) => {
      const member = await ports.people.find(organizationId, membershipId);
      if (!member) throw unknownPerson();
      await this.change(ports, organizationId, member, next(member), what);
    });
  }

  /** The one place where a membership changes. */
  private async change(ports: AccessAdministrationPorts, organizationId: string, member: Member, next: Pick<Member, "role" | "enabled">, what: string) {
    if (ports.actor.kind === "person" && ports.actor.userId === member.userId) throw new AccessAdminError(`You can't ${what} yourself. Ask another administrator.`, 409, "yourself");
    if (next.role === member.role && next.enabled === member.enabled) return;
    const staysAdministrator = next.role === "admin" && next.enabled;
    if (!staysAdministrator && ports.administrators.length === 1 && ports.administrators[0] === member.id)
      throw new AccessAdminError("This is the last administrator who can sign in. Make someone else an administrator first.", 409, "last_administrator");
    await ports.people.save({ ...member, ...next });
    const append = (action: "member.role_changed" | "member.reactivated" | "member.deactivated", data: Record<string, string>) =>
      ports.audit.append(organizationId, ports.actor, { action, targetId: member.id, data: { userId: member.userId, ...data } });
    if (next.enabled !== member.enabled) await append(next.enabled ? "member.reactivated" : "member.deactivated", { role: next.role });
    if (next.role !== member.role) await append("member.role_changed", { previousRole: member.role, role: next.role });
    if (member.enabled && !next.enabled) await endLinksOf(ports, ports.actor, organizationId, member.id, new Date());
  }
}
