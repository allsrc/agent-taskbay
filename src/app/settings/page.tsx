"use client";

import { useState } from "react";
import Link from "next/link";
import type { Route } from "next";
import { ArrowRight, ShieldCheck, Trash2 } from "lucide-react";
import { InfoCard } from "@/components/a2a/primitives";
import { Page } from "@/components/console/page";
import { NotificationSettings } from "@/components/settings/notifications/notification-settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cardSurface } from "@/components/patterns/card-surface";
import { useSession } from "@/components/session-context";
import { cn } from "@/lib/utils";
import { OUTPUT_MODE_OPTIONS, useSettingsStore } from "@/store/settings-store";

function ToggleRow({ title, desc, code = false, checked, onChange }: { title: string; desc: string; /** `desc` is a value, not a sentence. */ code?: boolean; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-3 py-2.5 first:pt-0 last:pb-0">
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{title}</span>
        <span className={cn("block text-[11px] break-words text-muted-foreground", code && "font-mono")}>{desc}</span>
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={title} />
    </label>
  );
}

export default function SettingsPage() {
  const settings = useSettingsStore();
  const [extension, setExtension] = useState("");
  const admin = useSession().role === "admin";

  return (
    <Page
      title="Settings"
      size="default"
      description="Your own choices. They affect only you."
    >
      <NotificationSettings />
      <section className="space-y-4" aria-label="Requests you send">
        <p className="text-sm text-muted-foreground">Defaults for the requests you send. They are saved in this browser.</p>
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          <InfoCard label="Request defaults">
            <p className="mb-3 text-xs text-muted-foreground">The kinds of answer you accept, used when an agent&apos;s card does not declare its own (<span className="font-mono">acceptedOutputModes</span>).</p>
            <div className="divide-y">
              {OUTPUT_MODE_OPTIONS.map((mode) => (
                <ToggleRow key={mode.key} title={mode.title} desc={mode.key} code checked={settings.acceptedOutputModes.includes(mode.key)} onChange={() => settings.toggleOutputMode(mode.key)} />
              ))}
              <ToggleRow title="Return immediately" desc="Get the task back as soon as it is created, not when it is done." checked={settings.returnImmediately} onChange={settings.setReturnImmediately} />
              <div className="flex items-center gap-3 pt-2.5">
                <div className="min-w-0 flex-1">
                  <Label htmlFor="history-length" className="text-sm font-normal">History length</Label>
                  <p id="history-length-help" className="text-[11px] text-muted-foreground">How many messages the agent sends back with a task. Empty means no limit.</p>
                </div>
                <Input id="history-length" aria-describedby="history-length-help" value={settings.historyLength} onChange={(event) => settings.setHistoryLength(event.target.value)} placeholder="No limit" inputMode="numeric" className="w-24 text-sm" />
              </div>
            </div>
          </InfoCard>

          <InfoCard label="Extensions">
            <p className="mb-3 text-xs text-muted-foreground">Extension URIs activated on every request, in addition to the ones Taskbay uses itself.</p>
            <div className="divide-y">
              {settings.extensions.map((item) => (
                <div key={item.uri} className="flex items-center gap-1 py-2.5 first:pt-0">
                  <div className="min-w-0 flex-1">
                    <ToggleRow title={item.uri.split("/").filter(Boolean).slice(-2).join("/")} desc={item.uri} code checked={item.enabled} onChange={() => settings.toggleExtension(item.uri)} />
                  </div>
                  <Button variant="ghost" size="icon" aria-label={`Remove extension ${item.uri}`} onClick={() => settings.removeExtension(item.uri)}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
            <form
              className="mt-4 flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!extension.trim()) return;
                settings.addExtension(extension.trim());
                setExtension("");
              }}
            >
              <Input value={extension} onChange={(event) => setExtension(event.target.value)} placeholder="https://example.com/a2a/extensions/trace/v1" className="font-mono text-xs" aria-label="Extension URI" />
              <Button type="submit" variant="outline">Add</Button>
            </form>
          </InfoCard>
        </div>
      </section>

      {admin && (
        <Link href={"/admin" as Route} className={cn(cardSurface, "mt-8 flex-row items-center justify-start gap-3 p-4 text-left")}>
          <ShieldCheck className="size-5 text-brand-text" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Organization administration</span>
            <span className="block text-sm text-muted-foreground">People, teams, agent access, policies and the audit trail.</span>
          </span>
          <ArrowRight className="size-4 text-muted-foreground" />
        </Link>
      )}
    </Page>
  );
}
