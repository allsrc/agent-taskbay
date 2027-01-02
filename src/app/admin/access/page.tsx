"use client";

import { useState } from "react";
import { Page } from "@/components/console/page";
import { useAdminData } from "@/components/admin/admin-data";
import { ErrorLine, WhenLoaded } from "@/components/admin/admin-status";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Panel } from "@/components/patterns/layout";
import { Pill } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useKnownAgents } from "@/components/admin/use-known-agents";
import { grantStanding, PAUSED_BECAUSE, recipientName, type Grant, type SecurityView } from "@/lib/admin-access";
import { agentOptionLabel } from "@/store/agent-store";

function Field({ id, label, help, children }: { id: string; label: string; help?: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label htmlFor={id}>{label}</Label>{children}{help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>}</div>;
}

/** One line per grant: the agent and what it covers, who holds it, and a way to take it back. */
function GrantList({ view, grants, label, note }: { view: SecurityView; grants: Grant[]; label: string; note?: (grant: Grant) => string }) {
  const { change, busy } = useAdminData();
  const { confirm, dialog } = useConfirm();
  const agents = useKnownAgents();
  const sorted = [...grants].sort((a, b) => agents.name(a.agentId).localeCompare(agents.name(b.agentId)) || recipientName(view, a).localeCompare(recipientName(view, b)));
  return (
    <>
    {dialog}
    <ul className="divide-y" aria-label={label}>
      {sorted.map((grant) => (
        <li key={grant.id} className="flex items-center gap-3 px-4 py-2.5 text-sm sm:px-5">
          <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
            <div className="min-w-0 flex-1">
              <p className="break-words"><span className="font-medium">{agents.name(grant.agentId)}</span><span className="text-muted-foreground"> · {agents.scope(grant.agentId, grant.skillId)}</span></p>
              <p className="text-xs break-words text-muted-foreground">{recipientName(view, grant)}{note && ` · ${note(grant)}`}</p>
            </div>
            <Pill tone="neutral" className="mt-1.5 sm:mt-0">{grant.permission === "operate" ? "Read and operate" : "Read"}</Pill>
          </div>
          <Button variant="outline" size="sm" disabled={busy} aria-label={`Revoke ${agents.name(grant.agentId)} from ${recipientName(view, grant)}`}
            onClick={async () => {
              const who = recipientName(view, grant);
              if (await confirm({ title: `Revoke access to ${agents.name(grant.agentId)}?`, description: `“${who}” loses ${grant.permission === "operate" ? "read and operate" : "read"} access now, unless another grant gives it.`, confirmLabel: "Revoke", destructive: true }))
                void change({ action: "revokeGrant", grantId: grant.id });
            }}>Revoke</Button>
        </li>
      ))}
    </ul>
    </>
  );
}

export default function AgentAccessPage() {
  const { change, busy } = useAdminData();
  const { agents, ids } = useKnownAgents();
  const [agentId, setAgentId] = useState("");
  const selected = agents.find((agent) => agent.id === agentId);
  return (
    <Page title="Agent access" description="Operators and viewers see only the agents they are granted. Administrators reach every agent.">
      <WhenLoaded>
        {(view) => {
          const active = view.grants.filter((grant) => grantStanding(view, grant, ids) === "in_effect");
          const paused = view.grants.flatMap((grant) => {
            const standing = grantStanding(view, grant, ids);
            return standing === "in_effect" || standing === "revoked" ? [] : [{ grant, because: PAUSED_BECAUSE[standing] }];
          });
          return (
            <div className="space-y-4">
              <ErrorLine />
              <div className="grid gap-4 xl:grid-cols-2 xl:items-start">
                <Panel title="Grant access">
                  <form className="grid gap-3" onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    const [subjectType, subjectId] = String(form.get("subject")).split(":");
                    void change({ action: "grant", subjectType, subjectId, agentId: form.get("agentId"), skillId: form.get("skillId") || null, permission: form.get("permission") });
                  }}>
                    <Field id="grant-subject" label="Who">
                      <NativeSelect id="grant-subject" name="subject" defaultValue="" required>
                        <option value="">Choose who gets access</option>
                        <option value={`organization:${view.organizationId}`}>Everyone in the organization</option>
                        <optgroup label="Teams">{view.teams.filter((team) => team.enabled).map((team) => <option key={team.id} value={`team:${team.id}`}>{team.name}</option>)}</optgroup>
                        <optgroup label="People">{view.memberships.map((member) => <option key={member.id} value={`membership:${member.id}`}>{member.name} ({member.role})</option>)}</optgroup>
                      </NativeSelect>
                    </Field>
                    <Field id="grant-agent" label="Agent">
                      <NativeSelect id="grant-agent" name="agentId" value={agentId} onChange={(event) => setAgentId(event.target.value)} required>
                        <option value="">Choose an agent</option>
                        {agents.map((agent) => <option key={agent.id} value={agent.id}>{agentOptionLabel(agent, agent.cardUrl)}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field id="grant-scope" label="Covers" help="A grant for one skill lets people send only to agents that support skill routing.">
                      <NativeSelect key={agentId} id="grant-scope" name="skillId" aria-describedby="grant-scope-help">
                        <option value="">Whole agent</option>
                        {selected?.view?.skills.map((skill) => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
                      </NativeSelect>
                    </Field>
                    <Field id="grant-permission" label="Permission">
                      <NativeSelect id="grant-permission" name="permission"><option value="read">Read</option><option value="operate">Read and operate</option></NativeSelect>
                    </Field>
                    <Button type="submit" disabled={busy} className="justify-self-start">Grant access</Button>
                  </form>
                </Panel>

                <Panel title="Agent credentials" description={<>Set and rotate on the server with <span className="font-mono">npm run security:credentials</span>. Secret values are never shown.</>}>
                  <ul className="divide-y">
                    {agents.length === 0 && <li className="text-sm text-muted-foreground">No agents connected.</li>}
                    {agents.map((agent) => {
                      const credential = view.credentials.find((item) => item.agentId === agent.id);
                      return (
                        <li key={agent.id} className="flex items-center justify-between gap-2 py-2 text-sm first:pt-0 last:pb-0">
                          <span className="min-w-0 truncate">{agentOptionLabel(agent, agent.cardUrl)}</span>
                          {credential ? <Pill tone={credential.enabled ? "success" : "danger"}>{credential.kind} · {credential.enabled ? "configured" : "revoked"}</Pill> : <Pill tone="neutral">none</Pill>}
                        </li>
                      );
                    })}
                  </ul>
                </Panel>
              </div>

              <Panel title="Active grants" description={`${active.length} in effect`} bodyClassName="p-0 sm:p-0">
                {active.length === 0 ? <p className="p-4 text-sm text-muted-foreground sm:px-5">No grants in effect. Until you add one, operators and viewers see no agents.</p>
                  : <GrantList view={view} grants={active} label="Active grants" />}
              </Panel>

              {paused.length > 0 && (
                <Panel title="Paused grants" description="Not in effect now. Each one applies again when its reason is gone, unless you revoke it." bodyClassName="p-0 sm:p-0">
                  <GrantList view={view} grants={paused.map(({ grant }) => grant)} label="Paused grants" note={(grant) => paused.find((item) => item.grant === grant)!.because} />
                </Panel>
              )}
            </div>
          );
        }}
      </WhenLoaded>
    </Page>
  );
}
