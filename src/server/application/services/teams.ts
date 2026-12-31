import type { Actor } from "../ports/actor";
import { AccessAdminError, type AccessAdministrationPorts, type AccessAdministrationUnitOfWork } from "../ports/people";
import { administer, requireText } from "./people";

const sameName = (one: string, other: string) => one.normalize("NFC").toLowerCase() === other.normalize("NFC").toLowerCase();

/** Teams: named groups of people that a grant can name. Two enabled teams never have the same name. */
export class TeamService {
  constructor(private readonly work: AccessAdministrationUnitOfWork) {}

  async create(actor: Actor, organizationId: string, name: string): Promise<string> {
    const text = requireText(name, 200, "a team name");
    return administer(this.work, actor, organizationId, async (ports) => {
      await this.requireFreeName(ports, organizationId, text);
      const team = await ports.teams.add(organizationId, text);
      await ports.audit.append(organizationId, ports.actor, { action: "team.created", targetId: team.id, data: { teamName: team.name } });
      return team.id;
    });
  }

  async rename(actor: Actor, organizationId: string, teamId: string, name: string): Promise<void> {
    const text = requireText(name, 200, "a team name");
    await administer(this.work, actor, organizationId, async (ports) => {
      const team = await this.team(ports, organizationId, teamId);
      if (team.name === text) return;
      if (team.enabled) await this.requireFreeName(ports, organizationId, text, team.id);
      await ports.teams.save({ ...team, name: text });
      await ports.audit.append(organizationId, ports.actor, { action: "team.renamed", targetId: team.id, data: { previousName: team.name, teamName: text } });
    });
  }

  /** A disabled team keeps its people and grants, but its grants do not apply until it is enabled again. */
  async setEnabled(actor: Actor, organizationId: string, teamId: string, enabled: boolean): Promise<void> {
    await administer(this.work, actor, organizationId, async (ports) => {
      const team = await this.team(ports, organizationId, teamId);
      if (team.enabled === enabled) return;
      if (enabled) await this.requireFreeName(ports, organizationId, team.name);
      await ports.teams.save({ ...team, enabled });
      await ports.audit.append(organizationId, ports.actor, { action: enabled ? "team.enabled" : "team.disabled", targetId: team.id, data: { teamName: team.name } });
    });
  }

  async addMember(actor: Actor, organizationId: string, teamId: string, membershipId: string): Promise<void> {
    await administer(this.work, actor, organizationId, async (ports) => {
      const team = await this.team(ports, organizationId, teamId);
      if (!team.enabled) throw new AccessAdminError("This team is disabled. Enable it first.", 409, "team_disabled");
      const member = await this.member(ports, organizationId, membershipId);
      if (!member.enabled || !member.accountEnabled) throw new AccessAdminError("This person is deactivated. Reactivate them first.", 409, "person_deactivated");
      if (await ports.teams.addMember(team.id, member.id))
        await ports.audit.append(organizationId, ports.actor, { action: "team.member_added", targetId: team.id, data: { teamName: team.name, membershipId: member.id, userId: member.userId } });
    });
  }

  /** Works for disabled teams and deactivated people too: it only ever takes access away. */
  async removeMember(actor: Actor, organizationId: string, teamId: string, membershipId: string): Promise<void> {
    await administer(this.work, actor, organizationId, async (ports) => {
      const team = await this.team(ports, organizationId, teamId);
      const member = await this.member(ports, organizationId, membershipId);
      if (await ports.teams.removeMember(team.id, member.id))
        await ports.audit.append(organizationId, ports.actor, { action: "team.member_removed", targetId: team.id, data: { teamName: team.name, membershipId: member.id, userId: member.userId } });
    });
  }

  private async team(ports: AccessAdministrationPorts, organizationId: string, teamId: string) {
    const team = await ports.teams.find(organizationId, teamId);
    if (!team) throw new AccessAdminError("Unknown team.", 404, "unknown_team");
    return team;
  }

  private async member(ports: AccessAdministrationPorts, organizationId: string, membershipId: string) {
    const member = await ports.people.find(organizationId, membershipId);
    if (!member) throw new AccessAdminError("Unknown person.", 404, "unknown_person");
    return member;
  }

  /** Checked here and not by an index: older installations may already have two teams with one name. */
  private async requireFreeName(ports: AccessAdministrationPorts, organizationId: string, name: string, exceptId?: string) {
    if ((await ports.teams.enabled(organizationId)).some((team) => team.id !== exceptId && sameName(team.name, name)))
      throw new AccessAdminError("There is already an enabled team with this name.", 409, "team_name_taken");
  }
}
