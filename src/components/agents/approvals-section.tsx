"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { InfoCard } from "@/components/a2a/primitives";
import { DecisionButton } from "@/components/approvals/decision-button";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Callout } from "@/components/patterns/data-display";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { audienceText, audienceWarning, chatsOf, laterText, reachText, SHARE_LABEL, shareText } from "@/lib/approval-channels";
import { useServerResource } from "@/lib/use-server-resource";
import type { AgentApprovalsView } from "@/shared/agent-approvals";
import type { ShareAction } from "@/shared/channel-types";
import { isolate } from "@/shared/isolate";
import { useAgentSetting } from "./use-agent-setting";

const SHARES = Object.keys(SHARE_LABEL) as ShareAction[];

/** Who hears of an agent's approvals, and whether they can be decided in a chat. Nothing where the server says that there is nothing to choose. */
export function ApprovalsSection({ agentId }: { agentId: string }) {
  const { data: view, error, status, refresh } = useServerResource<AgentApprovalsView | null>(`/api/agents/${encodeURIComponent(agentId)}/approval-audience`);
  if (view) return <InfoCard label="Approvals">{view.choice ? <ApprovalSettings agentId={agentId} view={view} choice={view.choice} onChanged={refresh} /> : <ApprovalSummary view={view} />}</InfoCard>;
  return error && status !== 403 && status !== 404 ? <InfoCard label="Approvals"><p role="alert" className="text-sm text-danger">{error}</p></InfoCard> : null;
}

/** For people who may decide them and cannot change this. */
function ApprovalSummary({ view }: { view: AgentApprovalsView }) {
  return (
    <div className="space-y-1.5 text-sm">
      <p className="own-box break-words">{audienceText(view, false)}</p>
      <Everybody view={view} />
      {chatsOf(view).length > 0 && <p className="text-muted-foreground">{shareText(view)}</p>}
    </div>
  );
}

function ApprovalSettings({ agentId, view, choice: { team, teams }, onChanged }: { agentId: string; view: AgentApprovalsView; choice: NonNullable<AgentApprovalsView["choice"]>; onChanged: () => void }) {
  const { saving, error, save } = useAgentSetting(agentId, onChanged);
  const { confirm, dialog } = useConfirm();
  // What was chosen shows at once, until the settings are read again or saving fails.
  const [chosen, setChosen] = useState<{ team?: string; share?: ShareAction; over: AgentApprovalsView } | null>(null);
  const now = chosen?.over === view ? chosen : null, stored = team?.id ?? "", first = now?.team ?? stored, share = now?.share ?? view.shareAction;
  const warning = audienceWarning(view), later = laterText(view);

  async function saveTeam(event: FormEvent) {
    event.preventDefault();
    if (!saving && first !== stored && await save({ approvalTeamId: first || null })) toast.success("Saved");
  }
  async function chooseShare(next: ShareAction) {
    if (saving || next === share) return;
    if (share === "never" && !await confirm({ title: "Show titles and actions of this agent in Slack and Teams?", description: "People can then approve and reject there. What was shown stays in your chat history, also if you turn this off later.", confirmLabel: "Show them", irreversible: true })) return;
    setChosen({ ...now, share: next, over: view });
    if (!await save({ shareAction: next })) setChosen(null);
  }

  return (
    <div className="space-y-4 text-sm">
      {dialog}
      <div>
        {teams.length || team ? (
          <form onSubmit={(event) => void saveTeam(event)}>
            <Label htmlFor="tell-first" className="mb-1.5">Tell first</Label>
            <div className="flex gap-2">
              <NativeSelect id="tell-first" value={first} onChange={(event) => setChosen({ ...now, team: event.target.value, over: view })} aria-describedby={first ? "tell-first-help" : undefined}>
                <option value="">Everyone who can review</option>
                {team && !team.enabled && <option value={team.id}>{isolate(team.name)} (disabled)</option>}
                {teams.map(({ id, name }) => <option key={id} value={id}>{isolate(name)}</option>)}
              </NativeSelect>
              <DecisionButton type="submit" disabled={saving || first === stored}>{saving && first !== stored && <Loader2 className="animate-spin" />} Save</DecisionButton>
            </div>
            {first && <p id="tell-first-help" className="mt-1.5 text-muted-foreground">If nobody has decided after an hour, or half of the time if that is shorter, everyone who can review is told. They can always decide in Taskbay.</p>}
          </form>
        ) : <p className="text-muted-foreground">Everyone who can review is told. To tell a few of them first, <Link href="/admin/teams" className="text-foreground underline underline-offset-4">create a team</Link>.</p>}
        {/* It is about what is stored, and must never be read as being about a team that is not saved yet. */}
        {first !== stored ? <p className="mt-3" data-testid="audience">Save to see whom this tells.</p> : (
          <>
            <p className="own-box mt-3 break-words" data-testid="audience">{audienceText(view, true)}{later && ` ${later}`}</p>
            <Everybody view={view} />
            {warning && <Callout tone="warning" className="mt-3"><p className="own-box break-words">{warning}</p></Callout>}
          </>
        )}
      </div>
      {chatsOf(view).length > 0 && (
        <div className="border-t pt-4">
          <p id="share-action" className="mb-2 font-medium">Show the action and buttons in Slack and Teams</p>
          <RadioGroup value={share} onValueChange={(next) => void chooseShare(next as ShareAction)} aria-labelledby="share-action" aria-describedby="share-action-help">
            {SHARES.map((value) => <label key={value} className="flex items-start gap-2.5"><RadioGroupItem value={value} aria-label={SHARE_LABEL[value]} className="mt-0.5" /><span>{SHARE_LABEL[value]}</span></label>)}
          </RadioGroup>
          <p id="share-action-help" className="mt-2 text-muted-foreground">High-risk requests, forms and edits always open Taskbay. A change reaches open cards within five minutes.</p>
        </div>
      )}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </div>
  );
}

/** Everybody by name, where the sentence above only counts them. */
function Everybody({ view: { people, total, skillOnly } }: { view: AgentApprovalsView }) {
  return (
    <>
      {total > 3 && (
        <details className="mt-1">
          <summary className="text-brand-text focus-visible:ring-ring/50 w-fit cursor-pointer rounded text-xs outline-none focus-visible:ring-3">Show all {total}</summary>
          <ul className="mt-1.5 space-y-1 text-[13px]">
            {people.map(({ name, channels }, index) => <li key={index} className="own-box break-words"><bdi>{name}</bdi> <span className="text-muted-foreground">· {reachText(channels)}</span></li>)}
            {total > people.length && <li className="text-muted-foreground">and {total - people.length} more</li>}
          </ul>
        </details>
      )}
      {skillOnly && <p className="mt-1.5 text-muted-foreground">People who can review one skill only are told about approvals for that skill too.</p>}
    </>
  );
}
