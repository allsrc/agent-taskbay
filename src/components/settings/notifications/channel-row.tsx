"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useConfirm } from "@/components/patterns/confirm-dialog";
import { SegmentedControl } from "@/components/patterns/segmented-control";
import { StatusDot } from "@/components/patterns/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { problemText } from "@/lib/channel-problems";
import { failureFromError } from "@/lib/command-failure";
import type { MyChannelView, NotifyChoice, PersonalChannelKind } from "@/shared/channel-types";
import type { ChangeMine } from "./use-my-channels";

const NAME: Readonly<Record<PersonalChannelKind, string>> = { slack: "Slack", teams: "Teams", email: "Email" };
const CHOICES: ReadonlyArray<{ value: NotifyChoice; label: string }> = [{ value: "needs_me", label: "What needs me" }, { value: "all", label: "Everything" }, { value: "off", label: "Nothing" }];
const Text = ({ children }: { children: ReactNode }) => <p className="text-sm break-words text-muted-foreground">{children}</p>;

interface Step {
  channel: MyChannelView; busy: boolean;
  /** Somebody took a step here, so what comes next gets the focus. Not when the page is opened. */
  stepped: boolean;
  /** Runs one change of this channel, and says so once it is done. Answers whether it worked. */
  act(path: string, request: Parameters<ChangeMine>[1], said?: string): Promise<boolean>;
}
const ON_ITS_WAY = "A test is on its way.";

/** One way to be reached outside Taskbay: the link that is there, or the next step to one. */
export function ChannelRow({ channel, change }: { channel: MyChannelView; change: ChangeMine }) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState("");
  const [done, setDone] = useState("");
  const [stepped, setStepped] = useState(false);
  const name = NAME[channel.kind], step: Step = { channel, busy, stepped, act: async (path, request, said = "") => {
    // Before the change, because what it brings takes the focus when it appears.
    setStepped(true); setBusy(true); setRefused(""); setDone("");
    try { await change(path, request); setDone(said); return true; }
    catch (cause) { setRefused(failureFromError(cause, "Could not do that.").message); return false; }
    finally { setBusy(false); }
  } };
  return (
    <section aria-label={name} className="grid gap-3 py-5 first:pt-0 last:pb-0 sm:grid-cols-[8rem_1fr]">
      <h3 className="text-sm font-medium">{name}</h3>
      <div className="grid min-w-0 justify-items-start gap-3">
        {channel.accountId && <Linked {...step} />}
        {(!channel.accountId || channel.pendingId) && <Linking {...step} />}
        {refused && <p role="alert" className="text-sm break-words text-danger">{refused}</p>}
        {/* Everything else shows by itself, and is said for those who do not see it. */}
        <p role="status" className={done === ON_ITS_WAY ? "text-sm text-muted-foreground" : "sr-only"}>{done}</p>
      </div>
    </section>
  );
}

function Linked({ channel: { kind, accountId, pendingId, label, notify, problem, domains, working }, busy, stepped, act }: Step) {
  const { confirm, dialog } = useConfirm(), name = NAME[kind], wrong = pendingId ? null : problem;
  const first = useRef<HTMLParagraphElement>(null), justLinked = useRef(stepped);
  useEffect(() => { if (justLinked.current) first.current?.focus(); }, []);
  const unlink = async () => {
    if (await confirm({ title: kind === "email" ? "Unlink this address?" : `Unlink your ${name} account?`, description: kind === "email" ? "You get no more mail from Taskbay." : `You get nothing more in ${name}, and what is there loses its buttons.`, confirmLabel: "Unlink" }))
      void act(`links/${accountId}`, { method: "DELETE" }, "Unlinked.");
  };
  return (
    <>
      {dialog}
      <p ref={first} tabIndex={-1} className="text-sm break-words outline-none">Linked as <bdi className="font-medium">{label}</bdi>.</p>
      {!working ? <Text>{name} does not work at the moment. Nothing is sent until it works again.</Text> : wrong && <p className="text-sm break-words text-warning">{problemText(wrong, { kind, own: "linked", domains })}</p>}
      <SegmentedControl size="sm" label={`What ${name === NAME.email ? "you get by email" : `you get in ${name}`}`} value={notify} options={[...CHOICES]} onValueChange={(next) => { if (next !== notify && !busy) void act("settings", { method: "PUT", json: { accountId, notify: next } }, "Saved."); }} />
      <div className="flex flex-wrap gap-2">
        {working && <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(`links/${accountId}/test`, { method: "POST" }, ON_ITS_WAY)}>Send me a test</Button>}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void unlink()}>Unlink</Button>
      </div>
    </>
  );
}

/** One step at a time: where to send a code, then the code. Each form has a key, so the field of the next one is a new one and can take the focus. */
function Linking({ channel, busy, stepped, act }: Step) {
  const { kind, state, pendingId, pendingLabel, problem, domains, working } = channel, name = NAME[kind], mail = kind === "email", field = useId(), wrong = pendingId && state === "problem" ? problem : null;
  const [typed, setTyped] = useState(wrong ? pendingLabel ?? "" : "");
  const [code, setCode] = useState("");
  const ask = (event: FormEvent) => { event.preventDefault(); setCode(""); void act("links", { json: { kind, typed } }); };
  const confirm = (event: FormEvent) => { event.preventDefault(); void act(`links/${pendingId}/confirm`, { json: { code } }, "Linked."); };
  const again = <Button variant="ghost" disabled={busy} className="-ml-2.5" onClick={() => void act(`links/${pendingId}`, { method: "DELETE" })}>Start again</Button>;
  if (state === "locked") return <Text>Too many attempts. Try again tomorrow.</Text>;
  if (state === "finding") return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
      <p role="status" className="flex min-w-0 items-baseline gap-2.5 text-sm"><StatusDot tone="info" live /><span className="min-w-0 break-words">{!working ? `${name} does not work at the moment. If no code comes, start again later.` : mail ? "If this address can receive mail, a code is on its way." : `Looking for you in ${name}…`}</span></p>
      {again}
    </div>
  );
  if (state === "code_sent") return (
    <form key="code" className="w-full space-y-1.5" onSubmit={confirm}>
      <Label htmlFor={field} className="leading-relaxed font-normal">
        <span className="min-w-0 break-words">{mail ? <>If <bdi className="font-medium">{pendingLabel}</bdi> can receive mail, a code is on its way.</> : <>{name} sent a code to <bdi className="font-medium">{pendingLabel}</bdi>.</>} Type it here. It is valid for 15 minutes.</span>
      </Label>
      <div className="flex flex-wrap gap-x-2 gap-y-1">
        <Input id={field} value={code} onChange={(event) => setCode(event.target.value)} autoFocus={stepped} required inputMode="numeric" autoComplete="one-time-code" maxLength={20} placeholder="1234 5678" className="w-32 font-mono" />
        <Button type="submit" disabled={busy} className="mr-2.5">Link</Button>
        {again}
      </div>
    </form>
  );
  if (!working) return <Text>{name} does not work at the moment. You can link your {mail ? "address" : "account"} once it works again.</Text>;
  return (
    <form key="ask" className="w-full space-y-1.5" onSubmit={ask}>
      <Label htmlFor={field} className="font-normal">{mail ? "Your address" : `Email you use in ${name}, or your member ID`}</Label>
      <div className="flex flex-wrap gap-2">
        <Input id={field} value={typed} onChange={(event) => setTyped(event.target.value)} autoFocus={stepped} required type={mail ? "email" : "text"} autoComplete="email" spellCheck={false} maxLength={320} aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? `${field}-wrong` : undefined} className="min-w-0 flex-1 basis-56 sm:max-w-xs" />
        <Button type="submit" disabled={busy}>Send code</Button>
      </div>
      {wrong && <p id={`${field}-wrong`} role="alert" className="text-sm break-words text-danger">{problemText(wrong, { kind, own: "pending", domains })}</p>}
    </form>
  );
}
