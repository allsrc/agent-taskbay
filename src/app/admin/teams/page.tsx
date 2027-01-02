"use client";

import { useState } from "react";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Plus, X } from "lucide-react";
import { Page } from "@/components/console/page";
import { useAdminData } from "@/components/admin/admin-data";
import { ErrorLine, WhenLoaded } from "@/components/admin/admin-status";
import { useKnownAgents } from "@/components/admin/use-known-agents";
import { Panel } from "@/components/patterns/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { grantStanding, personName, type SecurityView } from "@/lib/admin-access";

type Team = SecurityView["teams"][number];

/** "2 people · 1 grant", and the paused grants when there are any. */
function teamSize(view: SecurityView, team: Team, agentIds?: ReadonlySet<string>) {
  const people = view.teamMembers.filter((link) => link.teamId === team.id).length;
  const standings = view.grants.filter((grant) => grant.subjectType === "team" && grant.subjectId === team.id)
    .map((grant) => grantStanding(view, grant, agentIds)).filter((standing) => standing !== "revoked");
  const active = standings.filter((standing) => standing === "in_effect").length, paused = standings.length - active;
  return [`${people} ${people === 1 ? "person" : "people"}`, (active > 0 || !paused) && `${active} ${active === 1 ? "grant" : "grants"}`,
    paused > 0 && `${paused} paused ${paused === 1 ? "grant" : "grants"}`].filter(Boolean).join(" · ");
}

function TeamPanel({ view, team }: { view: SecurityView; team: Team }) {
  const { change, busy } = useAdminData();
  const { confirm, dialog } = useConfirm();
  const { ids } = useKnownAgents();
  const members = view.teamMembers.filter((link) => link.teamId === team.id)
    .map((link) => ({ ...link, name: personName(view, link.membershipId), role: view.memberships.find((member) => member.id === link.membershipId)?.role }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const candidates = view.memberships.filter((member) => !members.some((link) => link.membershipId === member.id)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Panel title={team.name} description={teamSize(view, team, ids)}
      action={<Button variant="outline" size="sm" disabled={busy} aria-label={`Disable ${team.name}`} onClick={async () => {
        if (await confirm({ title: `Disable team “${team.name}”?`, description: "Its grants stop applying now. The team keeps its people and grants, and you can enable it again.", confirmLabel: "Disable team", destructive: true }))
          void change({ action: "disableTeam", teamId: team.id });
      }}>Disable</Button>}>
      {dialog}
      {members.length === 0 ? <p className="text-sm text-muted-foreground">No one is in this team yet.</p> : (
        <ul className="divide-y" aria-label={`Members of ${team.name}`}>
          {members.map((member) => (
            <li key={member.id} className="flex items-center gap-2 py-1.5 text-sm first:pt-0">
              <span className="min-w-0 flex-1 truncate">{member.name} <span className="text-muted-foreground text-xs">{member.role ?? "deactivated"}</span></span>
              <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`Remove ${member.name} from ${team.name}`}
                onClick={async () => {
                  if (await confirm({ title: `Remove ${member.name} from “${team.name}”?`, description: "They lose the access that the team gives them now.", confirmLabel: "Remove", destructive: true }))
                    void change({ action: "removeTeamMember", teamId: team.id, membershipId: member.membershipId });
                }}><X /></Button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 && (
        <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); const id = String(new FormData(event.currentTarget).get("membershipId")); if (id) void change({ action: "addTeamMember", teamId: team.id, membershipId: id }); }}>
          <NativeSelect name="membershipId" aria-label={`Add to ${team.name}`} defaultValue="" required>
            <option value="">Add a person…</option>
            {candidates.map((member) => <option key={member.id} value={member.id}>{member.name} ({member.role})</option>)}
          </NativeSelect>
          <Button type="submit" variant="outline" disabled={busy}>Add</Button>
        </form>
      )}
    </Panel>
  );
}

export default function TeamsPage() {
  const { change, busy } = useAdminData();
  const { ids } = useKnownAgents();
  const [name, setName] = useState("");
  return (
    <Page title="Teams" description="A team is a group of people. Give the team a grant once and everyone in it gets that access.">
      <WhenLoaded>
        {(view) => {
          const byName = [...view.teams].sort((a, b) => a.name.localeCompare(b.name));
          const enabled = byName.filter((team) => team.enabled), disabled = byName.filter((team) => !team.enabled);
          return (
            <div className="space-y-6">
              <ErrorLine />
              <form className="flex max-w-md gap-2" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void change({ action: "createTeam", name: name.trim() }).then((ok) => ok && setName("")); }}>
                <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="New team name" aria-label="Team name" required maxLength={200} />
                <Button type="submit" disabled={busy}><Plus /> Create team</Button>
              </form>
              {enabled.length === 0 && <p className="text-sm text-muted-foreground">{disabled.length ? "Every team is disabled." : "No teams yet."}</p>}
              <div className="grid gap-4 xl:grid-cols-2 xl:items-start">{enabled.map((team) => <TeamPanel key={team.id} view={view} team={team} />)}</div>
              {disabled.length > 0 && (
                <section className="space-y-2">
                  <h2 className="font-heading text-base font-semibold">Disabled teams</h2>
                  <p className="text-sm text-muted-foreground">Their grants do not apply. Enabling a team brings back its people and grants as they were.</p>
                  <ul className="divide-y rounded-xl border bg-card" aria-label="Disabled teams">
                    {disabled.map((team) => (
                      <li key={team.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                        <div className="min-w-0 flex-1"><p className="truncate font-medium">{team.name}</p><p className="text-xs text-muted-foreground">{teamSize(view, team, ids)}</p></div>
                        <Button variant="outline" size="sm" disabled={busy} aria-label={`Enable ${team.name}`} onClick={() => void change({ action: "enableTeam", teamId: team.id })}>Enable</Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          );
        }}
      </WhenLoaded>
    </Page>
  );
}
