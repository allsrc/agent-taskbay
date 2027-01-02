"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Callout } from "@/components/patterns/data-display";
import { ResponsiveDialog } from "@/components/patterns/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api-fetch";
import { reviewerLabel } from "@/lib/approvals";
import { useServerResource } from "@/lib/use-server-resource";
import { startOver } from "@/shared/bar-text";
import { isolate } from "@/shared/isolate";
import { FormFields } from "@/components/chat/structured-form";
import { STRUCTURED_FORM_EXTENSION_URI, STRUCTURED_FORM_MEDIA_TYPE, formFromPart, initialValues, validateForm, type FormValues } from "@/shared/structured-form";
import type { DecisionRequestView, DecisionRisk, ProposedAction, ReviewerOption } from "@/shared/decision-types";
import type { DurableTaskView } from "@/shared/task-types";

const LIFETIMES = [{ label: "1 hour", hours: 1 }, { label: "8 hours", hours: 8 }, { label: "24 hours", hours: 24 }, { label: "7 days", hours: 168 }];

/**
 * A person records an action that needs sign-off before it goes to the agent, whether or not the agent asked for one.
 * Mount it only while it is open, so each time starts clean.
 */
export function RequestApprovalDialog({ taskId, open, onOpenChange, onCreated }: { taskId: string; open: boolean;
  onOpenChange: (open: boolean) => void; onCreated?: () => void }) {
  const formId = useId();
  const titleField = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const reviewers = useServerResource<{ reviewers: ReviewerOption[] }>(`/api/reviewers?taskId=${encodeURIComponent(taskId)}&for=proposal`);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"message" | "form">("message");
  const [values, setValues] = useState<FormValues | null>(null);
  const [risk, setRisk] = useState<DecisionRisk>("medium");
  const [hours, setHours] = useState(24);
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per form, so a retried submit after a lost response returns the same request.
  const requestKey = useRef(crypto.randomUUID());
  // When the agent asked for structured input (and advertises the form extension), the reply can be the agent's own form.
  const task = useServerResource<{ task: DurableTaskView }>(`/api/tasks/${encodeURIComponent(taskId)}`);
  const agents = useServerResource<{ agents: Array<{ id: string; card?: { capabilities?: { extensions?: Array<{ uri?: string }> } } }> }>("/api/agents");
  const offered = useMemo(() => {
    const view = task.data?.task;
    const extensions = (agents.data?.agents.find((agent) => agent.id === view?.agentId)?.card?.capabilities?.extensions ?? []).map((extension) => extension.uri ?? "");
    if (!view || !extensions.includes(STRUCTURED_FORM_EXTENSION_URI)) return undefined;
    for (const message of [...view.messages].reverse()) {
      if (message.role !== "agent" || !message.fromStatus) continue;
      const part = message.parts.find((candidate) => candidate.mediaType === STRUCTURED_FORM_MEDIA_TYPE);
      const form = part && formFromPart(part, extensions);
      return form && part ? { form, raw: part.value as Record<string, unknown> } : undefined;
    }
    return undefined;
  }, [task.data, agents.data]);
  const formValues = values ?? (offered ? initialValues(offered.form) : {});
  const formErrors = offered && mode === "form" ? validateForm(offered.form, formValues).errors : {};
  const people = reviewers.data?.reviewers ?? [];
  // The request would hold the conversation, and nobody could ever approve it.
  const nobodyLeft = people.length > 0 && people.every((reviewer) => reviewer.barred !== null);
  const valid = !nobodyLeft && title.trim().length > 0 && (mode === "form" && offered ? Object.keys(formErrors).length === 0 : text.trim().length > 0);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true); setError(null);
    try {
      const { decision } = await apiFetch<{ decision: DecisionRequestView }>("/api/decisions", { json: {
        taskId, requestKey: requestKey.current, title: title.trim(), summary: summary.trim(), risk,
        action: (mode === "form" && offered
          ? { kind: "send_data", form: offered.raw, values: validateForm(offered.form, formValues).submission }
          : { kind: "send_message", text }) satisfies ProposedAction, expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
        ...(assignee ? { assignedMembershipId: assignee } : {}) } });
      toast.success("Approval requested");
      onCreated?.(); onOpenChange(false);
      router.push(`/approvals/${decision.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the approval request.");
    } finally { setBusy(false); }
  }

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      initialFocus={titleField}
      title="Request approval"
      description="Record an action for a reviewer to approve before it is sent to the agent. Nothing is sent until someone approves it."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" form={formId} disabled={!valid || busy}>{busy && <Loader2 className="animate-spin" />} Request approval</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-3 md:max-h-[60dvh] md:overflow-y-auto md:p-1 md:-m-1">
        {nobodyLeft && <Callout tone="warning" title="Nobody is left who may approve it">{startOver("Cancel the task")}</Callout>}
        <div className="flex flex-col gap-1.5"><Label htmlFor="ra-title">What needs approval</Label>
          <Input ref={titleField} id="ra-title" dir="auto" value={title} maxLength={300} onChange={(event) => setTitle(event.target.value)} placeholder="Delete the staging cluster" /></div>
        <div className="flex flex-col gap-1.5"><Label htmlFor="ra-summary">Context for the reviewer <span className="text-muted-foreground font-normal">(optional)</span></Label>
          <Textarea id="ra-summary" dir="auto" value={summary} maxLength={4000} rows={2} onChange={(event) => setSummary(event.target.value)} /></div>
        {offered && (
          <div className="flex flex-col gap-1.5"><Label htmlFor="ra-kind">Reply type</Label>
            <NativeSelect id="ra-kind" value={mode} onChange={(event) => setMode(event.target.value as "message" | "form")}>
              <option value="message">Text message</option><option value="form">Fill in the agent&apos;s form: {isolate(offered.form.title)}</option></NativeSelect></div>
        )}
        {mode === "form" && offered ? (
          <div className="border-border flex flex-col gap-3 rounded-lg border p-3" data-testid="request-form-values">
            <FormFields form={offered.form} values={formValues} errors={formErrors} onChange={(key, value) => setValues({ ...formValues, [key]: value })} />
            <p className="text-muted-foreground text-xs">The reviewer can change these values but not the form. Sent as one JSON data part if approved.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5"><Label htmlFor="ra-text">Message to send if approved</Label>
            <Textarea id="ra-text" dir="auto" value={text} maxLength={20000} rows={4} onChange={(event) => setText(event.target.value)} /></div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5"><Label htmlFor="ra-risk">Risk</Label>
            <NativeSelect id="ra-risk" value={risk} onChange={(event) => setRisk(event.target.value as DecisionRisk)}>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></NativeSelect></div>
          <div className="flex flex-col gap-1.5"><Label htmlFor="ra-expiry">Expires after</Label>
            <NativeSelect id="ra-expiry" value={hours} onChange={(event) => setHours(Number(event.target.value))}>
              {LIFETIMES.map((option) => <option key={option.hours} value={option.hours}>{option.label}</option>)}</NativeSelect></div>
        </div>
        <div className="flex flex-col gap-1.5"><Label htmlFor="ra-assignee">Assign to</Label>
          <NativeSelect id="ra-assignee" value={assignee} onChange={(event) => setAssignee(event.target.value)}>
            <option value="">Anyone with access</option>
            {people.map((reviewer) => <option key={reviewer.membershipId} value={reviewer.membershipId} disabled={reviewer.barred !== null}>{reviewerLabel(reviewer)}</option>)}
          </NativeSelect>
          {!nobodyLeft && people.some((reviewer) => reviewer.self && reviewer.barred) && <p className="text-muted-foreground text-xs">Someone else must decide it. You can withdraw it.</p>}</div>
        {error && <p role="alert" className="text-danger text-sm">{error}</p>}
      </form>
    </ResponsiveDialog>
  );
}
