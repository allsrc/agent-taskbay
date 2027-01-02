"use client";

import { useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { Callout } from "@/components/patterns/data-display";
import { DefinitionList, Panel } from "@/components/patterns/layout";
import { StatusDot } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { apiFetch, type ApiRequest } from "@/lib/api-fetch";
import { CHANNEL_NAME, channelErrorText, channelState } from "@/lib/channel-view";
import { failureFromError } from "@/lib/command-failure";
import { ago } from "@/lib/format-time";
import type { ChannelKind, ChannelSettingsView, ChannelsPageView } from "@/shared/channel-types";
import { HowTo } from "./channel-list";
import { CHANNEL_FORMS, type ChannelFormProps } from "./forms";
import { NotSent } from "./not-sent";
import { WebhookNumbers } from "./webhook-numbers";

const TURNED_OFF: Readonly<Record<ChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "email", webhook: "the webhook" };
const FORGET: Readonly<Record<ChannelKind, [what: string, removes: string]>> = { slack: ["this Slack app", "the token"], teams: ["this Teams app", "the client secret"], email: ["this mail server", "the login"], webhook: ["this webhook", "the address and the key"] };
const TURN_OFF: Readonly<Record<ChannelKind, string>> = {
  slack: "Nothing new is sent, and the cards in Slack lose their buttons. Everything stays in Taskbay.", teams: "Nothing new is sent, and the cards in Teams lose their buttons. Everything stays in Taskbay.",
  email: "No more mail is sent. Everything stays in Taskbay.", webhook: "Nothing more is sent to this address, also not what is waiting now. People still get their notifications in Taskbay.",
};

/** One channel: what state it is in, what can be done with it, and around the form of its kind everything that all of them share. */
export function ChannelPage({ channel: live, page, load, change }: { channel: ChannelSettingsView; page: ChannelsPageView; load(): Promise<void>; change(path: string, request: ApiRequest): Promise<ChannelsPageView> }) {
  const { kind, state, allowed, hasSecret } = live, name = CHANNEL_NAME[kind];
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [done, setDone] = useState("");
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (refused) alert.current?.scrollIntoView({ block: "center" }); }, [refused]);
  /** The settings that the form was opened with. It sends their version, so what somebody else saved since then is never overwritten without a word. */
  const [opened, setOpened] = useState({ config: live.config, version: live.version, form: 0 });
  const outdated = opened.version !== live.version;
  const settings = outdated ? { ...live, config: opened.config, version: opened.version } : live;
  const open = (next: ChannelSettingsView) => setOpened(({ form }) => ({ config: next.config, version: next.version, form: form + 1 }));

  /** Runs one action and says so. What was refused stays on the screen until the next one. */
  const act = async <T,>(work: Promise<T>, what: string): Promise<T> => {
    setBusy(true); setRefused(""); setDone("");
    try { const result = await work; setDone(what); return result; }
    catch (cause) { setRefused(channelErrorText(failureFromError(cause, "Could not do that.").message, kind)); throw cause; }
    finally { setBusy(false); }
  };
  /** One change of this channel, and what is stored after it. */
  const send = async (path: string, request: ApiRequest) => (await change(path, request)).channels.find((channel) => channel.kind === kind)!;
  const save: ChannelFormProps["save"] = async ({ config, secret }) => {
    const next = await act(send(kind, { method: "PUT", json: { config, ...(secret ? { secret } : {}), version: opened.version } }), "Saved.");
    setOpened(({ form }) => ({ config: next.config, version: next.version, form }));
  };
  /** Turning on or off leaves the settings, so a form that is open stays as it is, unless somebody else saved in the same moment. */
  const turn = (path: string, what: string, raises: number) => act(send(`${kind}/${path}`, { method: "POST" }), what)
    .then((next) => { if (next.version === (opened.version ?? 0) + raises) setOpened(({ form }) => ({ config: next.config, version: next.version, form })); }, () => undefined);
  const turnOff = async () => { if (await confirm({ title: `Turn off ${TURNED_OFF[kind]}?`, description: TURN_OFF[kind], confirmLabel: "Turn off" })) void turn("off", kind === "webhook" ? "Turned off." : "", 1); };
  const forget = async () => {
    const people = live.linked === 1 ? "1 person" : `${live.linked} people`;
    if (await confirm({ title: `Forget ${FORGET[kind][0]}?`, confirmLabel: "Forget", destructive: true,
      description: kind === "webhook" ? `Removes ${FORGET[kind][1]}.` : `Removes ${FORGET[kind][1]}, the settings${live.linked ? ` and the links of ${people}. People have to link again.` : "."}` })) void act(send(kind, { method: "DELETE" }), "Forgotten.").then(open, () => undefined);
  };
  const test = () => void act(apiFetch("/api/notifications/test", { method: "POST" }), "On its way. It also appears in your notifications.").then(load, () => undefined);

  const { text, tone, next } = channelState(live, { unattended: page.unattended.includes(kind) });
  const Form = CHANNEL_FORMS[kind], fixed = live.source === "environment", setUp = state !== "not_set_up", finished = !next;
  const on = state !== "off" && setUp, chat = kind === "slack" || kind === "teams";
  return (
    <div className="max-w-3xl space-y-4">
      {dialog}
      {refused && <p ref={alert} role="alert" className="border-danger/30 bg-danger/10 text-danger rounded-lg border px-3 py-2 text-sm break-words">{refused}</p>}
      {/* Without how long ago something was, which changes by itself. */}
      <p role="status" className="sr-only">{finished ? state === "on" && tone === "success" ? "On." : text : done}</p>
      {finished && (
        <Panel>
          <p data-testid="channel-state" className="flex items-baseline gap-2.5 text-sm font-medium"><StatusDot tone={tone} live={state === "checking" || state === "closing"} /><span className="min-w-0 break-words">{text}</span></p>
          {kind === "webhook" ? <WebhookNumbers readAt={page} /> : (
            <DefinitionList className="mt-4 border-t pt-4" items={[
              { label: "Last check", value: live.checkedAt ? ago(live.checkedAt) : "Not yet" },
              // While it is on, the line above says it.
              ...(chat && state !== "on" ? [{ label: `Last heard from ${name}`, value: live.heardAt ? ago(live.heardAt) : "Not yet" }] : []),
              { label: "Waiting", value: live.waiting },
              { label: "Not sent", value: live.notSent },
            ]} />
          )}
          {live.receivesAt && <p className="mt-4 border-t pt-4 text-sm text-muted-foreground">Address that {name} calls: <code className="font-mono text-xs break-all text-foreground">{live.receivesAt}</code></p>}
          {(fixed ? on : state !== "closing" || !allowed) && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-4">
              {kind === "webhook" && state === "on" && allowed && <Button variant="outline" disabled={busy} onClick={test}>Send test</Button>}
              {on && allowed && state !== "closing" && kind !== "webhook" && <Button variant="outline" disabled={busy || state === "checking"} onClick={() => void turn("check", "A worker was asked to check.", 0)}>Check now</Button>}
              {on && !fixed && (state !== "closing" || !allowed) && <Button variant="outline" disabled={busy} onClick={() => void turnOff()}>Turn off</Button>}
              {!on && allowed && hasSecret && <Button variant="outline" disabled={busy} onClick={() => void turn("check", "Turned on.", 1)}>Turn on</Button>}
              {!on && <Button variant="destructive" disabled={busy} onClick={() => void forget()}>Forget {FORGET[kind][0]}</Button>}
              <span role="status" className="text-sm text-muted-foreground">{done}</span>
            </div>
          )}
        </Panel>
      )}
      {outdated && <Callout tone="warning" title="Somebody else changed this channel" action={<Button size="sm" variant="outline" onClick={() => { setRefused(""); open(live); }}>Show what is stored</Button>}>What you see below is older. Nothing of it can be saved.</Callout>}
      {fixed ? <p className="text-sm text-muted-foreground">It can only be changed on the server, with <code className="font-mono text-xs">A2A_NOTIFY_WEBHOOK_URL</code> and its secret.</p>
        : !Form ? <p className="text-sm text-muted-foreground">This release cannot set up {name} in the browser.</p>
        : !allowed ? <p className="text-sm text-muted-foreground">{setUp ? `The operator does not allow these settings any more. To use it again, they have to be in` : `${name} is not allowed on this installation. The operator names it in`} <code className="font-mono text-xs">A2A_CHANNELS</code>{setUp && kind === "webhook" && <>, and the address in <code className="font-mono text-xs">A2A_ALLOWED_AGENT_ORIGINS</code></>}. <HowTo /></p>
        : state === "closing" ? <p className="text-sm text-muted-foreground">The settings can be changed once it is off.</p>
        : <Panel><Form key={opened.form} settings={settings} save={save} saving={busy} /></Panel>}
      {finished && kind !== "webhook" && live.notSent > 0 && <NotSent kind={kind} total={live.notSent} />}
    </div>
  );
}
