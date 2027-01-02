"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useCopy } from "@/components/patterns/code";
import { Callout } from "@/components/patterns/data-display";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { slackCreateLink, slackManifest } from "@/shared/slack-app";
import type { ChannelFormProps } from "./forms";

type Progress = "done" | "open" | "later";

/** A step that waits for an earlier one shows its title only. */
function Step({ number, title, progress, children }: { number: number; title: string; progress: Progress; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className={cn("flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px]",
        progress === "done" && "border-brand bg-brand-strong text-brand-foreground", progress === "open" && "border-foreground bg-card", progress === "later" && "bg-card text-muted-foreground")}>
        {progress === "done" ? <Check className="size-3.5" /> : number}
      </span>
      <div className="min-w-0 flex-1 space-y-3 pt-0.5">
        <h2 className={cn("text-sm font-medium", progress === "later" && "text-muted-foreground")}>{title}{progress === "done" && <span className="sr-only"> (done)</span>}</h2>
        {progress !== "later" && children}
      </div>
    </li>
  );
}
const Text = ({ children }: { children: ReactNode }) => <p className="text-sm leading-relaxed text-muted-foreground">{children}</p>;
const Help = ({ id, children }: { id: string; children: ReactNode }) => <p id={id} className="text-xs text-muted-foreground">{children}</p>;

/** The app itself: the address that Slack calls, and the way to create it. */
function App({ settings, save, saving }: ChannelFormProps) {
  const stored = typeof settings.config.publicOrigin === "string" ? settings.config.publicOrigin : "";
  const [address, setAddress] = useState(stored);
  const { copied, copy } = useCopy();
  const { receivesAt } = settings, typed = address.trim().replace(/\/+$/, "");
  return (
    <>
      <form className="space-y-1.5" onSubmit={(event) => { event.preventDefault(); save({ config: { ...settings.config, publicOrigin: typed } }).then(() => setAddress(typed), () => undefined); }}>
        <Label htmlFor="slack-address">Address Slack can reach</Label>
        <div className="flex flex-wrap gap-2">
          <Input id="slack-address" value={address} onChange={(event) => setAddress(event.target.value)} aria-describedby="slack-address-help" inputMode="url" autoComplete="off" spellCheck={false} maxLength={300} placeholder="https://taskbay.example.com" className="min-w-0 flex-1 basis-56 font-mono" />
          <Button type="submit" variant={settings.id ? "outline" : "default"} disabled={saving || (settings.id !== null && typed === stored)}>{settings.id ? "Save address" : "Continue"}</Button>
        </div>
        <Help id="slack-address-help">Leave it empty if this console is public. Otherwise enter a public address that leads here, without a path.</Help>
      </form>
      {settings.id && (
        <>
          {receivesAt?.startsWith("https://")
            ? <Text>Slack will call <code className="font-mono text-xs break-all text-foreground">{receivesAt}</code></Text>
            : <Callout tone="warning">Slack only calls addresses that start with <code className="font-mono text-xs">https://</code>. Without one, messages arrive and open Taskbay, but nobody can decide in Slack.</Callout>}
          <div className="flex flex-wrap gap-2">
            <a href={slackCreateLink(receivesAt)} target="_blank" rel="noreferrer" className={buttonVariants({ variant: settings.hasSecret ? "outline" : "default" })}>Create the app in Slack <ExternalLink /></a>
            <Button variant="outline" onClick={() => void copy(JSON.stringify(slackManifest(receivesAt), null, 2), "App settings")}>{copied ? <Check /> : <Copy />} Copy the settings</Button>
          </div>
          <Text>The button opens Slack with everything filled in. Or choose <b className="font-medium text-foreground">Create New App</b>, <b className="font-medium text-foreground">From a manifest</b> there, and paste the copied settings.</Text>
          <Text>Use a shared administrator account and add a second collaborator. If the person who installs the app leaves, Slack may remove it. Whoever can change this app can decide in the name of your reviewers.</Text>
          {settings.hasSecret && <Text>After a change of the address, enter it in Slack too: <b className="font-medium text-foreground">Interactivity &amp; Shortcuts</b>, Request URL.</Text>}
        </>
      )}
    </>
  );
}

/** Two secrets that are never shown again. What was typed stays in the fields when it could not be saved. */
function Secrets({ settings, save, saving, onSaved }: ChannelFormProps & { onSaved(): void }) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget, typed = new FormData(form), value = (name: string) => String(typed.get(name) ?? "").trim();
    save({ config: settings.config, secret: { botToken: value("botToken"), signingSecret: value("signingSecret") } }).then(() => { form.reset(); onSaved(); }, () => undefined);
  };
  const secret = { type: "password", autoComplete: "off", spellCheck: false, required: !settings.hasSecret, className: "font-mono" };
  return (
    <form className="space-y-3" onSubmit={submit}>
      <div className="space-y-1.5"><Label htmlFor="slack-token">Bot token</Label><Input id="slack-token" name="botToken" maxLength={1000} placeholder="xoxb-…" aria-describedby="slack-token-help" {...secret} /><Help id="slack-token-help">In Slack under Install App. It starts with xoxb-.</Help></div>
      <div className="space-y-1.5"><Label htmlFor="slack-signing">Signing secret</Label><Input id="slack-signing" name="signingSecret" maxLength={200} aria-describedby="slack-signing-help" {...secret} /><Help id="slack-signing-help">In Slack under Basic Information.</Help></div>
      <Text>{settings.hasSecret ? "An empty field keeps the stored value." : "Both are stored encrypted and never shown again."}</Text>
      <Button type="submit" disabled={saving}>Save and check</Button>
    </form>
  );
}

/** Sets up the one Slack app of an organization. Everything it shows comes from the stored settings, so a reload goes on where it was. */
export function SlackForm({ settings, save, saving }: ChannelFormProps) {
  const [shown, setShown] = useState<"app" | "secrets" | null>(null);
  const form = { settings, save, saving }, created = settings.id !== null, works = settings.state === "on" || settings.state === "waiting";
  // A token that Slack no longer accepts is asked for again.
  const stored = settings.hasSecret && settings.state !== "broken";
  const extra = Array.isArray(settings.config.extraScopes) ? settings.config.extraScopes.filter((scope) => typeof scope === "string") : [];
  return (
    <div className="space-y-6">
      {extra.length > 0 && <Callout tone="warning" title="This app may do more than Taskbay needs">Remove these rights in Slack under OAuth &amp; Permissions, and install the app again: <span className="font-mono text-xs break-words">{extra.join(", ")}</span></Callout>}
      <ol className="space-y-6">
        <Step number={1} title="Create the app" progress={settings.hasSecret ? "done" : "open"}>
          {settings.hasSecret && <Button variant="outline" size="sm" aria-expanded={shown === "app"} onClick={() => setShown(shown === "app" ? null : "app")}>Address and app settings</Button>}
          {(!settings.hasSecret || shown === "app") && <App {...form} />}
        </Step>
        <Step number={2} title="Install it to your workspace" progress={stored ? "done" : created ? "open" : "later"}>
          {!stored && <Text>In Slack, open <b className="font-medium text-foreground">Install App</b>. Your workspace may have to approve it first. You can leave this page and come back.</Text>}
        </Step>
        <Step number={3} title="Paste two values" progress={stored ? "done" : created ? "open" : "later"}>
          {stored && <Button variant="outline" size="sm" aria-expanded={shown === "secrets"} onClick={() => setShown(shown === "secrets" ? null : "secrets")}>Replace token or secret</Button>}
          {(!stored || shown === "secrets") && <Secrets {...form} onSaved={() => setShown(null)} />}
        </Step>
        <Step number={4} title="Link your own account" progress={settings.linked ? "done" : works ? "open" : "later"}>
          {settings.linked ? <Text>{settings.linked === 1 ? "1 person has" : `${settings.linked} people have`} linked an account. Everybody does it for themselves in Settings.</Text>
            : <><Text>Slack sends you a code, and you type it into Taskbay. Everybody does it for themselves in Settings.</Text><Link href="/settings" className={buttonVariants({ variant: "outline" })}>Open Settings</Link></>}
        </Step>
        <Step number={5} title="Send yourself a test" progress={settings.heardAt ? "done" : works && settings.linked ? "open" : "later"}>
          {settings.heardAt ? <Text>Slack has reached this console, so cards can have buttons.</Text>
            : <><Text>In Settings, choose <b className="font-medium text-foreground">Send me a test</b>. Then press <b className="font-medium text-foreground">Confirm that this works</b> in that message. It proves that Slack can reach this console. Until then, cards have no buttons.</Text><Link href="/settings" className={buttonVariants({ variant: "outline" })}>Open Settings</Link></>}
        </Step>
      </ol>
    </div>
  );
}
