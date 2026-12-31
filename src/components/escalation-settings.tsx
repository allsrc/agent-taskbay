"use client";
import { useCallback, useEffect, useState } from "react";
import { useAdminData } from "./admin/admin-data";
import { Panel } from "./patterns/layout";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { NativeSelect } from "./ui/native-select";
import { apiFetch } from "@/lib/api-fetch";
import { failureFromError } from "@/lib/command-failure";
import { agentOptionLabel, useAgentStore } from "@/store/agent-store";
import type { EscalationPolicyView } from "@/shared/workflow-types";

interface PolicyData { policies: EscalationPolicyView[]; people: Record<string, string> }

/** Where overdue, owned work goes. Part of the Admin screens, which load the organization's people. */
export function EscalationSettings() {
  const members = useAdminData().data?.memberships.filter((member) => ["admin", "operator"].includes(member.role)) ?? [];
  const agents = useAgentStore((state) => state.agents);
  const [data, setData] = useState<PolicyData>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => apiFetch<PolicyData>("/api/escalation-policies"), []);
  useEffect(() => {
    let active = true;
    void load().then((value) => { if (active) setData(value); }, (cause: unknown) => { if (active) setError(failureFromError(cause).message); });
    return () => { active = false; };
  }, [load]);

  async function save(input: { agentId: string | null; targetMembershipId: string; enabled: boolean }) {
    setBusy(true); setError("");
    try {
      await apiFetch("/api/escalation-policies", { method: "PUT", json: input });
      setData(await load());
    } catch (cause) { setError(failureFromError(cause, "Could not save the rule.").message); }
    finally { setBusy(false); }
  }
  const scopeName = (agentId: string | null) => {
    if (agentId === null) return "All agents";
    const agent = agents.find((item) => item.id === agentId);
    return agent ? agentOptionLabel(agent, agent.cardUrl) : "Removed agent";
  };

  return (
    <Panel title="Escalation" description="When owned work passes its due time, it is handed to this reviewer, once per due time.">
      {error && <p role="alert" className="text-danger mb-3 text-sm">{error}</p>}
      {data && (
        <>
          {data.policies.length === 0 ? <p className="text-sm text-muted-foreground">No rules yet, so overdue work is only marked as overdue.</p> : (
            <ul className="divide-y" aria-label="Escalation rules">
              {data.policies.map((policy) => (
                <li key={policy.id} className="flex items-center gap-3 py-2 text-sm first:pt-0">
                  <span className="min-w-0 flex-1"><span className="font-medium">{scopeName(policy.agentId)}</span> <span className="text-muted-foreground">to</span> {data.people[policy.targetMembershipId] ?? "Unknown person"}
                    {!policy.enabled && <span className="text-muted-foreground"> (off)</span>}</span>
                  <Button size="sm" variant="outline" disabled={busy} aria-label={`${policy.enabled ? "Turn off" : "Turn on"} the rule for ${scopeName(policy.agentId)}`}
                    onClick={() => save({ agentId: policy.agentId, targetMembershipId: policy.targetMembershipId, enabled: !policy.enabled })}>{policy.enabled ? "Turn off" : "Turn on"}</Button>
                </li>
              ))}
            </ul>
          )}
          <form className="mt-4 grid gap-3 border-t pt-4 sm:grid-cols-2" onSubmit={(event) => {
            event.preventDefault(); const form = new FormData(event.currentTarget);
            void save({ agentId: String(form.get("agentId")) || null, targetMembershipId: String(form.get("targetMembershipId")), enabled: true });
          }}>
            <div className="space-y-1.5">
              <Label htmlFor="escalation-agent">Applies to</Label>
              <NativeSelect id="escalation-agent" name="agentId" defaultValue="">
                <option value="">All agents</option>
                {agents.map((agent) => <option key={agent.id} value={agent.id}>{agentOptionLabel(agent, agent.cardUrl)}</option>)}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="escalation-target">Escalate to</Label>
              <NativeSelect id="escalation-target" name="targetMembershipId" required defaultValue="">
                <option value="">Choose a person</option>
                {members.map((member) => <option key={member.id} value={member.id}>{member.name} ({member.role})</option>)}
              </NativeSelect>
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">A rule for one agent goes before the rule for all agents. Saving a rule for the same agent replaces it.</p>
            <Button type="submit" disabled={busy} className="justify-self-start">Save rule</Button>
          </form>
        </>
      )}
      {!data && !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
    </Panel>
  );
}
