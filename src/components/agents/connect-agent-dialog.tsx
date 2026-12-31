"use client";

import { useRef, useState, type RefObject } from "react";
import { ArrowLeft, Link2, Loader2, ShieldCheck, Zap } from "lucide-react";
import { toast } from "sonner";
import { viewAgentCard, type AgentView } from "@/shared/agent-card";
import { AgentAvatar, Chip } from "@/components/a2a/primitives";
import { Callout, Stepper, type StepState } from "@/components/patterns/data-display";
import { DefinitionList } from "@/components/patterns/layout";
import { ResponsiveDialog } from "@/components/patterns/responsive-dialog";
import { Pill } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { useAgentStore } from "@/store/agent-store";
import { useServerResource } from "@/lib/use-server-resource";
import { bindingName, unsupportedText } from "@/components/agents/agent-status";
import { apiFetch } from "@/lib/api-fetch";
import type { ConnectionView } from "@/shared/connection-interface";
import { TaskDiscoveryNotice } from "@/components/agents/task-discovery-notice";

const STEP_TITLES = ["Agent Card", "Review", "Connect"];

/** Administrative registration with optional card preview and separate server credential setup. */
export function ConnectAgentDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new agent after it is saved, so the caller can take the person to it. */
  onConnected: (agentId: string) => void;
}) {
  const cardUrl = useRef<HTMLInputElement>(null);
  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Connect an agent"
      description="Add an A2A agent to the catalog by its Agent Card URL."
      className="sm:max-w-lg"
      initialFocus={cardUrl}
    >
      {open && <ConnectFlow cardUrl={cardUrl} onDone={(agentId) => { onOpenChange(false); onConnected(agentId); }} />}
    </ResponsiveDialog>
  );
}

/** Mounted only while the dialog is open, so every open starts from step 0. */
function ConnectFlow({ cardUrl, onDone }: { cardUrl: RefObject<HTMLInputElement | null>; onDone: (agentId: string) => void }) {
  const refresh = useAgentStore((state) => state.refresh);
  const session = useServerResource<{ taskDiscoveryCap?: string }>("/api/auth/session");
  const [step, setStep] = useState(0);
  const [url, setUrl] = useState("");
  const [nickname, setNickname] = useState("");
  const [view, setView] = useState<AgentView | null>(null);
  /** Set when Taskbay could not use this agent if it were connected. */
  const [unusable, setUnusable] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function fetchCard() {
    setBusy(true);
    setError(null);
    try {
      const { card, connection } = await apiFetch<{ card: unknown; connection: ConnectionView }>("/api/agents/preview", { json: { cardUrl: url } });
      const read = viewAgentCard(card);
      setView(read);
      setUnusable(connection.binding === null ? unsupportedText(read.bindings) : null);
      setStep(1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not fetch the Agent Card.");
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const { agent, check } = await apiFetch<{ agent: { id: string }; check: { reachable: boolean; message?: string } }>("/api/agents", { json: { cardUrl: url, nickname: nickname.trim() || null } });
      if (check.reachable) toast.success("Agent connected", { description: nickname.trim() || view?.name });
      else toast.warning("Agent registered, but it did not answer", { description: check.message });
      await refresh();
      onDone(agent.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to connect the agent.");
    } finally {
      setBusy(false);
    }
  }

  const schemes = view?.security.length ? view.security : [];
  const steps = STEP_TITLES.map((title, index) => ({
    title,
    state: (index < step ? "complete" : index === step ? "current" : "upcoming") as StepState,
  }));
  const back = (
    <Button variant="ghost" disabled={busy} onClick={() => { setError(null); setStep(step - 1); }}>
      <ArrowLeft /> Back
    </Button>
  );

  return (
    <div className="flex flex-col gap-5">
      <Stepper steps={steps} />

      {step === 0 && (
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => { event.preventDefault(); if (url.trim() && !busy) void fetchCard(); }}
        >
          <Field>
            <FieldLabel htmlFor="card-url">Agent Card URL</FieldLabel>
            <InputGroup>
              <InputGroupAddon><Link2 /></InputGroupAddon>
              <InputGroupInput
                id="card-url"
                type="url"
                ref={cardUrl}
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://agents.company.com/.well-known/agent-card.json"
                className="font-mono text-xs"
              />
            </InputGroup>
            <FieldDescription>Fetch the card to review what the agent can do before adding it.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="agent-nickname">Nickname (optional)</FieldLabel>
            <Input id="agent-nickname" value={nickname} maxLength={100} onChange={(event) => setNickname(event.target.value)} placeholder="For example: Support (LangGraph)" />
            <FieldDescription>Your own name for this agent. Use it to tell apart agents whose cards share a name. It must be unique and can be changed later.</FieldDescription>
          </Field>
          <Callout tone="info" icon={ShieldCheck} title="Protected card?">
            Register its URL directly, then configure the credentials on the server.
          </Callout>
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" disabled={busy || !url.trim()} onClick={() => void connect()}>Register URL only</Button>
            <Button type="submit" disabled={busy || !url.trim()}>
              {busy ? <Loader2 className="animate-spin" /> : <Zap />} Fetch Agent Card
            </Button>
          </div>
        </form>
      )}

      {step === 1 && view && (
        <div className="flex flex-col gap-5">
          <div className="flex items-start gap-3 rounded-xl border bg-sunken p-4">
            <AgentAvatar name={view.name} id={url} size="lg" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="font-heading text-base font-semibold">{view.name}</div>
              {view.description && <p className="line-clamp-3 text-sm text-muted-foreground">{view.description}</p>}
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <Chip>v{view.version}</Chip>
                <Chip>{view.skills.length} skill{view.skills.length === 1 ? "" : "s"}</Chip>
                {view.streaming && <Pill tone="success">Streaming</Pill>}
                {view.pushNotifications && <Pill tone="info">Push notifications</Pill>}
              </div>
            </div>
          </div>
          <DefinitionList
            items={[
              { label: "Advertised security", value: schemes.length ? schemes.join(", ") : "None advertised" },
              { label: "Interfaces", value: view.bindings.length ? view.bindings.map(bindingName).join(", ") : "—" },
            ]}
          />
          {unusable && <Callout tone="warning" title="Taskbay cannot talk to this agent">{unusable} You can still connect it and come back when its card offers JSON-RPC or HTTP+JSON.</Callout>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {back}
            {/* A later step takes the focus over from a button that is gone; the dialog already knows where to return it. */}
            <Button autoFocus onClick={() => setStep(2)}>Continue</Button>
          </div>
        </div>
      )}

      {step === 2 && view && (
        <div className="flex flex-col gap-5">
          <div className="space-y-1">
            <h3 className="font-heading text-base font-semibold">Connect {view.name}</h3>
            <p className="text-sm text-muted-foreground">Three things happen from here:</p>
          </div>
          <ol className="space-y-3 text-sm">
            {["The agent is registered in this catalog.", "Configure its service credentials on the server, if it needs any.", "Grant people access under Administration, Agent access."].map((text, index) => (
              <li key={text} className="flex gap-3">
                <span className="flex size-5 shrink-0 items-center justify-center rounded-full border bg-sunken font-mono text-[11px] text-muted-foreground">{index + 1}</span>
                <span>{text}</span>
              </li>
            ))}
          </ol>
          <TaskDiscoveryNotice cap={session.data?.taskDiscoveryCap} />
          {error && <Callout tone="danger">{error}</Callout>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {back}
            <Button autoFocus disabled={busy} onClick={() => void connect()}>
              {busy && <Loader2 className="animate-spin" />} Connect agent
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
