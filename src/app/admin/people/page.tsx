"use client";

import { useState } from "react";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Search, UserPlus } from "lucide-react";
import { Page } from "@/components/console/page";
import { useAdminData } from "@/components/admin/admin-data";
import { ErrorLine, WhenLoaded } from "@/components/admin/admin-status";
import { LinkedAccounts } from "@/components/admin/linked-accounts";
import { useKnownAgents } from "@/components/admin/use-known-agents";
import { Callout } from "@/components/patterns/data-display";
import { PersonAvatar } from "@/components/patterns/person-avatar";
import { Pill } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { effectiveGrants, ROLE_HELP, ROLE_ORDER, teamsOf, type SecurityView } from "@/lib/admin-access";
import { identityProviderKind, personIdName } from "@/shared/identity-provider";

type Member = SecurityView["memberships"][number];

const roleName = (role: string) => role[0].toUpperCase() + role.slice(1);

function AddPerson({ issuer }: { issuer: string | null }) {
  const { change, busy } = useAdminData();
  const [open, setOpen] = useState(false);
  const [role, setRole] = useState("viewer");
  const idName = personIdName(issuer);
  const entra = identityProviderKind(issuer) === "entra";
  if (!open) return <Button onClick={() => setOpen(true)}><UserPlus /> Add person</Button>;
  return (
    <form className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2" onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void change({ action: "provisionMember", subject: form.get("subject"), displayName: form.get("displayName"), role: form.get("role") }).then((ok) => ok && setOpen(false));
    }}>
      <div className="space-y-1.5"><Label htmlFor="person-name">Name</Label><Input id="person-name" name="displayName" autoFocus required maxLength={200} placeholder="Ada Lovelace" /></div>
      <div className="space-y-1.5">
        <Label htmlFor="person-subject">{idName}</Label>
        <Input id="person-subject" name="subject" required maxLength={255} aria-describedby="person-subject-help" autoComplete="off" spellCheck={false} className="font-mono" />
        <p id="person-subject-help" className="text-xs text-muted-foreground">
          {entra ? "Copy it from the person's page in the Entra admin center. It is not their email address." : <>The exact <code>sub</code> claim from your sign-in provider. It is not their email address.</>}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="person-role">Role</Label>
        <NativeSelect id="person-role" name="role" value={role} onChange={(event) => setRole(event.target.value)} aria-describedby="person-role-help">
          {ROLE_ORDER.map((name) => <option key={name} value={name}>{roleName(name)}</option>)}
        </NativeSelect>
        <p id="person-role-help" className="text-xs text-muted-foreground">{ROLE_HELP[role]}</p>
      </div>
      <p className="text-xs text-muted-foreground sm:pt-6">
        They can sign in as soon as you add them, through <span className="font-mono">{issuer}</span>. A new operator or viewer sees no agents until you grant access.
        Adding someone who is already here changes their role and turns them back on.
      </p>
      <div className="flex gap-2 sm:col-span-2">
        <Button type="submit" disabled={busy}>Add person</Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}

/** More grants than this fold away, so one person with many agents does not fill the screen. */
const FIRST_GRANTS = 4;

function Person({ view, member, manage }: { view: SecurityView; member: Member; manage: boolean }) {
  const { change, busy } = useAdminData();
  const { confirm, dialog } = useConfirm();
  const agents = useKnownAgents();
  const self = member.id === view.identity.selfMembershipId;
  const teams = teamsOf(view, member.id);
  const grants = effectiveGrants(view, member.id, agents.ids);
  const links = view.links.filter((link) => link.membershipId === member.id);
  const [allGrants, setAllGrants] = useState(false);
  // Asked first, because the arrow keys change a closed select at once.
  const changeRole = async (role: string) => {
    if (await confirm({ title: `Make ${member.name} ${role === "viewer" ? "a" : "an"} ${role}?`, description: ROLE_HELP[role], confirmLabel: "Change role" }))
      void change({ action: "changeRole", membershipId: member.id, role });
  };
  return (
    <li className="flex flex-col gap-2 px-4 py-3 @2xl:flex-row @2xl:items-start @2xl:gap-4">
      {dialog}
      <div className="flex min-w-0 items-center gap-3 @2xl:w-64 @2xl:shrink-0">
        <PersonAvatar name={member.name} />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{member.name}{self && <span className="text-muted-foreground font-normal"> (you)</span>}</p>
          {manage && !self ? (
            <div className="mt-1 w-28">
              <NativeSelect value={member.role} disabled={busy} aria-label={`Role of ${member.name}`} onChange={(event) => void changeRole(event.target.value)}>
                {ROLE_ORDER.map((role) => <option key={role} value={role}>{roleName(role)}</option>)}
              </NativeSelect>
            </div>
          ) : <p className="text-xs text-muted-foreground capitalize">{member.role}</p>}
        </div>
      </div>
      <dl className="grid min-w-0 flex-1 grid-cols-[3rem_1fr] gap-x-2 gap-y-1.5 text-xs">
        <dt className="text-muted-foreground flex min-h-6 items-center self-start">Teams</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
          {teams.length ? teams.map((name) => <Pill key={name} tone="neutral">{name}</Pill>) : <span className="text-muted-foreground">none</span>}
        </dd>
        <dt className="text-muted-foreground flex min-h-6 items-center self-start">Access</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-1.5">
          {member.role === "admin" ? <Pill tone="info">Every agent (administrator)</Pill>
            : grants.length === 0 ? <span className="text-danger">No grants, so no agents are visible</span>
            : (allGrants ? grants : grants.slice(0, FIRST_GRANTS)).map((grant) => (
              <Pill key={grant.id} tone="neutral" className="h-auto max-w-full py-1 whitespace-normal">
                <span>
                  {agents.name(grant.agentId)}{grant.skillId ? ` · ${agents.scope(grant.agentId, grant.skillId)}` : ""} · {grant.permission === "operate" ? "read and operate" : "read"}{" "}
                  <span className="text-muted-foreground">({grant.via === "team" ? `team ${grant.teamName}` : grant.via === "organization" ? "everyone" : "directly"})</span>
                </span>
              </Pill>
            ))}
          {member.role !== "admin" && grants.length > FIRST_GRANTS && (
            <Button variant="ghost" size="xs" aria-expanded={allGrants} aria-label={allGrants ? `Show fewer grants of ${member.name}` : `Show all ${grants.length} grants of ${member.name}`} onClick={() => setAllGrants(!allGrants)}>{allGrants ? "Show fewer" : `Show all ${grants.length}`}</Button>
          )}
        </dd>
        {links.length > 0 && <><dt className="text-muted-foreground flex min-h-6 items-center self-start">Linked</dt><dd className="min-w-0"><LinkedAccounts links={links} person={member.name} /></dd></>}
      </dl>
      {manage && !self && (
        <Button variant="outline" size="sm" disabled={busy} className="self-start" aria-label={`Deactivate ${member.name}`}
          onClick={async () => { if (await confirm({ title: `Deactivate ${member.name}?`, description: `They are signed out now and can't sign in.${links.length ? " Their linked accounts are removed." : ""} Their tasks and audit history stay.`, confirmLabel: "Deactivate", destructive: true })) void change({ action: "deactivateMember", membershipId: member.id }); }}>
          Deactivate
        </Button>
      )}
    </li>
  );
}

export default function PeoplePage() {
  const { change, busy } = useAdminData();
  const [query, setQuery] = useState("");
  return (
    <Page title="People" description="Everyone in the organization, the teams they are in and what they can reach.">
      <WhenLoaded>
        {(view) => {
          const manage = view.identity.mode === "oidc";
          const needle = query.trim().toLowerCase();
          const members = [...view.memberships]
            .filter((member) => !needle || member.name.toLowerCase().includes(needle) || member.role.includes(needle))
            .sort((a, b) => ROLE_ORDER.indexOf(a.role as typeof ROLE_ORDER[number]) - ROLE_ORDER.indexOf(b.role as typeof ROLE_ORDER[number]) || a.name.localeCompare(b.name));
          return (
            <div className="space-y-4">
              <ErrorLine />
              {manage ? <AddPerson issuer={view.identity.issuer} /> : (
                <Callout tone="info" title="Local development mode">
                  This console is signed in as one built-in administrator, so there is nobody else to manage. Run it with OIDC sign-in (see{" "}
                  <span className="font-mono">docs/guides/sign-in-and-roles.md</span>) to add people, set roles and deactivate accounts here.
                </Callout>
              )}
              <InputGroup className="max-w-sm">
                <InputGroupAddon><Search /></InputGroupAddon>
                <InputGroupInput value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name or role…" aria-label="Search people" />
              </InputGroup>
              {members.length === 0
                ? <p className="text-sm text-muted-foreground">{view.memberships.length ? "No one matches." : "No one has been added yet."}</p>
                : <ul className="@container divide-y rounded-xl border bg-card" aria-label="People">{members.map((member) => <Person key={member.id} view={view} member={member} manage={manage} />)}</ul>}
              {manage && view.inactiveMemberships.length > 0 && (
                <section className="space-y-2">
                  <h2 className="font-heading text-base font-semibold">Deactivated</h2>
                  <ul className="divide-y rounded-xl border bg-card" aria-label="Deactivated people">
                    {view.inactiveMemberships.map((member) => (
                      <li key={member.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                        <span className="min-w-0 flex-1 truncate">{member.name} <span className="text-muted-foreground text-xs capitalize">{member.role}</span></span>
                        <Button variant="outline" size="sm" disabled={busy} aria-label={`Reactivate ${member.name}`} onClick={() => void change({ action: "reactivateMember", membershipId: member.id })}>Reactivate</Button>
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
