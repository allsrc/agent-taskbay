"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { failureFromError } from "@/lib/command-failure";
import type { QuietHours } from "@/shared/channel-types";
import type { ChangeMine } from "./use-my-channels";

/** A night in the time zone of this browser, to start from. */
const night = (): QuietHours => ({ from: "22:00", to: "07:00", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });

/** When nothing new is sent outside Taskbay, for all channels of a person. */
export function QuietHoursRow({ quietHours, change }: { quietHours: QuietHours | null; change: ChangeMine }) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [done, setDone] = useState("");
  const save = async (next: QuietHours | null, said: string) => {
    setBusy(true); setRefused(""); setDone("");
    try { await change("settings", { method: "PUT", json: { quietHours: next } }); setDone(said); }
    catch (cause) { setRefused(failureFromError(cause, "Could not save that.").message); }
    finally { setBusy(false); }
  };
  return (
    <section aria-label="Quiet hours" className="grid gap-3 py-5 first:pt-0 last:pb-0 sm:grid-cols-[8rem_1fr]">
      <h3 className="text-sm font-medium">Quiet hours</h3>
      <div className="grid min-w-0 gap-3">
        <label className="flex cursor-pointer items-start gap-3">
          <Switch checked={quietHours !== null} disabled={busy} onCheckedChange={(on) => void save(on ? night() : null, on ? "Quiet hours are on." : "Quiet hours are off.")} aria-label="Quiet hours" className="mt-0.5" />
          <span className="min-w-0 text-sm text-muted-foreground">New messages wait until the end. An approval that expires meanwhile is only in Taskbay.</span>
        </label>
        {/* With what was saved as its key, the form starts over after each save. */}
        {quietHours && <Times key={JSON.stringify(quietHours)} saved={quietHours} busy={busy} save={(next) => void save(next, "Saved.")} />}
        {refused && <p role="alert" className="text-sm break-words text-danger">{refused}</p>}
        {/* It shows by itself, and is said for those who do not see it. */}
        <p role="status" className="sr-only">{done}</p>
      </div>
    </section>
  );
}

function Times({ saved, busy, save }: { saved: QuietHours; busy: boolean; save(next: QuietHours): void }) {
  const [next, setNext] = useState(saved);
  const zones = Intl.supportedValuesOf("timeZone"), changed = JSON.stringify(next) !== JSON.stringify(saved);
  const submit = (event: FormEvent) => { event.preventDefault(); save(next); };
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
      <div className="space-y-1.5"><Label htmlFor="quiet-from" className="font-normal">From</Label><Input id="quiet-from" type="time" required value={next.from} onChange={(event) => setNext({ ...next, from: event.target.value })} className="w-36" /></div>
      <div className="space-y-1.5"><Label htmlFor="quiet-to" className="font-normal">To</Label><Input id="quiet-to" type="time" required value={next.to} onChange={(event) => setNext({ ...next, to: event.target.value })} className="w-36" /></div>
      <div className="w-56 max-w-full space-y-1.5">
        <Label htmlFor="quiet-zone" className="font-normal">Time zone</Label>
        <NativeSelect id="quiet-zone" value={next.timeZone} onChange={(event) => setNext({ ...next, timeZone: event.target.value })}>
          {(zones.includes(next.timeZone) ? zones : [next.timeZone, ...zones]).map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
        </NativeSelect>
      </div>
      {changed && <Button type="submit" disabled={busy}>Save</Button>}
    </form>
  );
}
